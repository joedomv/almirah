import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { openDatabase } from '../db/open.ts'
import { SafeError } from '../safe-error.ts'
import { createJobs } from './jobs.ts'

const MINUTE = 60_000

async function start(dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))) {
  const db = await openDatabase({ dataDir, version: '1.0.0' })
  const clock = { now: Date.parse('2026-03-04T10:00:00Z') }
  const logged: string[] = []
  const runner = () => createJobs({ db, now: () => clock.now, monotonic: () => clock.now, log: (line) => void logged.push(line) })
  return { db, jobs: runner(), runner, clock, dataDir, logged }
}

test('a job runs in the server process, from the database (OPS-31)', async () => {
  const { jobs } = await start()
  const ran: unknown[] = []
  jobs.define('greet', async (payload) => void ran.push(payload))
  await jobs.enqueue('greet', { to: 'made-up' })
  expect(ran).toEqual([])
  await jobs.tick()
  expect(ran).toEqual([{ to: 'made-up' }])
  await jobs.tick()
  expect(ran).toHaveLength(1)
})

test('a failing job is retried with growing waits, then marked failed after five tries (OPS-32)', async () => {
  const { jobs, clock } = await start()
  let tries = 0
  jobs.define('flaky', async () => {
    tries++
    throw new SafeError('made-up failure')
  })
  await jobs.enqueue('flaky', {})
  await jobs.tick()
  expect(tries).toBe(1)
  // Not again at once: it waits a minute, then 2, 4, 8.
  await jobs.tick()
  expect(tries).toBe(1)
  for (const wait of [1, 2, 4, 8]) {
    clock.now += wait * MINUTE - 1
    await jobs.tick()
    clock.now += 1
    await jobs.tick()
  }
  expect(tries).toBe(5)
  expect(await jobs.failed()).toEqual([{ name: 'flaky', attempts: 5, error: 'made-up failure' }])
  clock.now += 60 * MINUTE
  await jobs.tick()
  expect(tries).toBe(5)
})

test('a job that succeeds on a retry is not listed as failed (OPS-32)', async () => {
  const { jobs, clock } = await start()
  let tries = 0
  jobs.define('once-flaky', async () => {
    if (++tries === 1) throw new Error('made-up failure')
  })
  await jobs.enqueue('once-flaky', {})
  await jobs.tick()
  clock.now += MINUTE
  await jobs.tick()
  expect(tries).toBe(2)
  expect(await jobs.failed()).toEqual([])
})

test('a schedule is stored in the database, and a run missed while the server was down happens once (OPS-33)', async () => {
  const first = await start()
  let runs = 0
  first.jobs.define('fetch', async () => void runs++)
  await first.jobs.every('fetch', 5 * MINUTE)
  await first.jobs.tick()
  expect(runs).toBe(1)
  first.clock.now += 5 * MINUTE
  await first.jobs.tick()
  expect(runs).toBe(2)
  await first.db.destroy()

  // An hour later the server starts again: the schedule is still there, and the twelve missed runs are one.
  const again = await start(first.dataDir)
  again.clock.now = first.clock.now + 60 * MINUTE
  again.jobs.define('fetch', async () => void runs++)
  await again.jobs.every('fetch', 5 * MINUTE)
  await again.jobs.tick()
  await again.jobs.tick()
  expect(runs).toBe(3)
  again.clock.now += 5 * MINUTE
  await again.jobs.tick()
  expect(runs).toBe(4)
})

test('a job left running when the server stopped runs again once its claim has expired, and that try counts (OPS-32)', async () => {
  const first = await start()
  first.jobs.define('slow', () => new Promise(() => {}))
  await first.jobs.enqueue('slow', {})
  first.jobs.tick().catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  await first.db.destroy().catch(() => {})

  const again = await start(first.dataDir)
  let ran = 0
  again.jobs.define('slow', async () => {
    ran++
    throw new SafeError('made-up failure')
  })
  await again.jobs.tick()
  expect(ran).toBe(0)
  again.clock.now += 11 * MINUTE
  await again.jobs.tick()
  expect(ran).toBe(1)
  // The crashed try was the first; this was the second.
  expect(again.logged).toEqual(['Job slow failed (try 2 of 5): made-up failure'])
})

test('a try cut off by a crash counts: a job cut off in its fifth try is failed, not run a sixth time (OPS-32)', async () => {
  const first = await start()
  let tries = 0
  first.jobs.define('flaky', async () => {
    if (++tries < 5) throw new SafeError('made-up failure')
    await new Promise(() => {})
  })
  await first.jobs.enqueue('flaky', {})
  for (const wait of [0, 1, 2, 4]) {
    first.clock.now += wait * MINUTE
    await first.jobs.tick()
  }
  first.clock.now += 8 * MINUTE
  first.jobs.tick().catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect(tries).toBe(5)
  await first.db.destroy().catch(() => {})

  const again = await start(first.dataDir)
  again.clock.now = first.clock.now + 11 * MINUTE
  again.jobs.define('flaky', async () => void tries++)
  await again.jobs.tick()
  expect(tries).toBe(5)
  expect(await again.jobs.failed()).toEqual([{ name: 'flaky', attempts: 5, error: 'The server stopped during this try.' }])
})

test('two runners on one database run a job once, and turn a due schedule into one job (OPS-31, OPS-33)', async () => {
  const { jobs, runner } = await start()
  const other = runner()
  let runs = 0
  for (const r of [jobs, other]) {
    r.define('once', async () => void runs++)
    r.define('scheduled', async () => void runs++)
  }
  await jobs.enqueue('once', {})
  await Promise.all([jobs.tick(), other.tick()])
  expect(runs).toBe(1)
  await jobs.every('scheduled', 5 * MINUTE)
  await Promise.all([jobs.tick(), other.tick()])
  expect(runs).toBe(2)
})

test('a job another runner is still running is not taken over until its claim expires', async () => {
  const { jobs, runner, clock } = await start()
  const other = runner()
  let taken = 0
  jobs.define('slow', () => new Promise(() => {}))
  other.define('slow', async () => void taken++)
  await jobs.enqueue('slow', {})
  jobs.tick().catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  await other.tick()
  expect(taken).toBe(0)
  clock.now += 11 * MINUTE
  await other.tick()
  expect(taken).toBe(1)
})

test('a failure is logged and kept by its kind only, unless its message is marked safe: no mailbox text reaches a log (OPS-12)', async () => {
  const { jobs, clock, logged } = await start()
  jobs.define('leaky', async () => {
    throw new SyntaxError('Unexpected token in "Made-up private words"')
  })
  jobs.define('safe', async () => {
    throw new SafeError('Gmail answered 503')
  })
  await jobs.enqueue('leaky', {})
  await jobs.enqueue('safe', {})
  for (const wait of [0, 1, 2, 4, 8]) {
    clock.now += wait * MINUTE
    await jobs.tick()
  }
  expect((await jobs.failed()).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
    { name: 'leaky', attempts: 5, error: 'SyntaxError' },
    { name: 'safe', attempts: 5, error: 'Gmail answered 503' },
  ])
  expect(logged.join('\n')).not.toContain('private words')
})

test('a job enqueued in a transaction that is undone never runs', async () => {
  const { db, jobs } = await start()
  let runs = 0
  jobs.define('undone', async () => void runs++)
  await db
    .transaction()
    .execute(async (trx) => {
      await jobs.enqueue('undone', {}, trx)
      throw new Error('made-up rollback')
    })
    .catch(() => {})
  await jobs.tick()
  expect(runs).toBe(0)
})

test('the runner is alive only while it is started (OPS-34)', async () => {
  const { jobs } = await start()
  expect(jobs.alive()).toBe(false)
  jobs.start(60_000)
  expect(jobs.alive()).toBe(true)
  jobs.stop()
  expect(jobs.alive()).toBe(false)
})

test('the runner is not alive when its ticks keep failing, and is while they succeed (OPS-34)', async () => {
  const { db, jobs, clock } = await start()
  jobs.start(24 * 60 * MINUTE)
  await jobs.tick()
  clock.now += 9 * MINUTE
  expect(jobs.alive()).toBe(true)
  await jobs.tick()
  await db.destroy()
  await expect(jobs.tick()).rejects.toThrow()
  clock.now += 9 * MINUTE
  expect(jobs.alive()).toBe(true)
  clock.now += 2 * MINUTE
  expect(jobs.alive()).toBe(false)
  jobs.stop()
})

test('the runner is not alive while one job has held it for over ten minutes (OPS-34)', async () => {
  const { jobs, clock } = await start()
  jobs.define('stuck', () => new Promise(() => {}))
  await jobs.enqueue('stuck', {})
  jobs.start(60_000)
  jobs.tick().catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  clock.now += 9 * MINUTE
  expect(jobs.alive()).toBe(true)
  clock.now += 2 * MINUTE
  expect(jobs.alive()).toBe(false)
  jobs.stop()
})

test("queuedFor reads one Person's waiting jobs of a name, never another's (APP-30, #55 review finding 1)", async () => {
  const { jobs } = await start()
  await jobs.enqueue('fetch', { personId: 'made-up-asha', page: 1 })
  await jobs.enqueue('fetch', { personId: 'made-up-ravi', page: 2 })
  await jobs.enqueue('other', { personId: 'made-up-asha' })
  expect(await jobs.queuedFor('fetch', 'made-up-asha')).toEqual([{ personId: 'made-up-asha', page: 1 }])
})

test('gaveUp runs once, when a job fails for good, with its payload (OPS-32, #55 review finding 6)', async () => {
  const { jobs, clock } = await start()
  const gaveUp: unknown[] = []
  jobs.define(
    'flaky',
    async () => Promise.reject(new SafeError('made-up outage')),
    async (payload) => void gaveUp.push(payload),
  )
  await jobs.enqueue('flaky', { personId: 'made-up-asha' })
  for (let i = 0; i < 6; i++) {
    await jobs.tick()
    expect(gaveUp).toHaveLength(i < 4 ? 0 : 1)
    clock.now += 20 * MINUTE
  }
  expect(gaveUp).toEqual([{ personId: 'made-up-asha' }])
})

test('a shutdown claims nothing more and waits for the job in hand, which finishes (#64 review finding 6)', async () => {
  const { db, jobs } = await start()
  let finish: (() => void) | undefined
  const done: string[] = []
  jobs.define('slow', (payload: { n: number }) => new Promise<void>((resolve) => (finish = () => resolve(void done.push(`slow ${payload.n}`)))))
  await jobs.enqueue('slow', { n: 1 })
  await jobs.enqueue('slow', { n: 2 })
  const ticking = jobs.tick()
  await vi.waitFor(() => expect(finish).toBeDefined())
  const stopped = jobs.shutdown(new Promise(() => {}))
  finish!()
  await stopped
  await ticking
  expect(done).toEqual(['slow 1'])
  // The second was never claimed: it waits, with no try counted, for the next start.
  expect(await db.selectFrom('job').select(['status', 'attempts']).execute()).toEqual([{ status: 'pending', attempts: 0 }])
})

test('a job still running at the shutdown deadline is put back with its try not counted (#64 review finding 6)', async () => {
  const { db, jobs } = await start()
  jobs.define('stuck', () => new Promise(() => {}))
  await jobs.enqueue('stuck', {})
  jobs.tick().catch(() => {})
  await vi.waitFor(async () => expect((await db.selectFrom('job').select('status').executeTakeFirstOrThrow()).status).toBe('running'))
  await jobs.shutdown(Promise.resolve())
  expect(await db.selectFrom('job').select(['status', 'attempts', 'lease_until']).execute()).toEqual([{ status: 'pending', attempts: 0, lease_until: null }])
})
