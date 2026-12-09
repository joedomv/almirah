import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { openDatabase } from '../db/open.ts'
import { createJobs } from './jobs.ts'

const MINUTE = 60_000

async function start(dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))) {
  const db = await openDatabase({ dataDir, version: '1.0.0' })
  const clock = { now: Date.parse('2026-03-04T10:00:00Z') }
  const jobs = createJobs({ db, now: () => clock.now, log: () => {} })
  return { db, jobs, clock, dataDir }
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
    throw new Error('made-up failure')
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

test('a job left running when the server stopped runs again on the next start', async () => {
  const first = await start()
  first.jobs.define('slow', () => new Promise(() => {}))
  await first.jobs.enqueue('slow', {})
  first.jobs.tick().catch(() => {})
  await new Promise((resolve) => setTimeout(resolve, 10))
  await first.db.destroy().catch(() => {})

  const again = await start(first.dataDir)
  let ran = 0
  again.jobs.define('slow', async () => void ran++)
  again.jobs.start(60_000)
  again.jobs.stop()
  await again.jobs.tick()
  expect(ran).toBe(1)
})

test('the runner is alive only while it is started (OPS-34)', async () => {
  const { jobs } = await start()
  expect(jobs.alive()).toBe(false)
  jobs.start(60_000)
  expect(jobs.alive()).toBe(true)
  jobs.stop()
  expect(jobs.alive()).toBe(false)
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
