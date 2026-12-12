import { expect, test } from 'vitest'
import { SafeError } from '../safe-error.ts'
import { STOPPED } from '../jobs/jobs.ts'
import { startSignedIn } from '../../test-support.ts'
import { newId } from '../db/id.ts'
import { releaseCheck, releaseFrom, statusJobs } from './status.ts'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../db/open.ts'
import { migrations } from '../../app.ts'
import { statfs } from 'node:fs/promises'

const MINUTE = 60_000

/** What `GET /api/status` answers, as far as these tests read it. */
type Status = {
  version: string
  releaseCheck: 'off' | 'failed' | 'done'
  newerRelease: string | null
  freeBytes: number
  targets: { name: string; lastSnapshotAt: number | null; lastCopyAt: number | null }[]
  connections: { name: string; address: string; status: string }[]
  indmoney: { status: string; checkedAt: number | null } | null
  failedJobs: { job: string; reason: string; tries: number }[]
  latestPrices: string | null
}

/** The signed-in Member's Person, or another Member's through `as`. */
const personOf = async (s: Awaited<ReturnType<typeof startSignedIn>>, as = s.signedIn()) => {
  const me: { member: { personId: string } } = await (await s.app.request('/api/me', as)).json()
  return me.member.personId
}

/** A job as the runner leaves it after its fifth failed try. */
const failedJob = (name: string, payload: unknown, error = 'TypeError') => ({ id: newId(), name, payload: JSON.stringify(payload), run_at: 0, attempts: 5, status: 'failed' as const, error })

const statusOf = async (s: Awaited<ReturnType<typeof startSignedIn>>, as = s.signedIn()) => {
  const res = await s.app.request('/api/status', as)
  expect(res.status).toBe(200)
  const body: Status = await res.json()
  return body
}

test('a job that fails five times appears in Status as failed, in words the server chose, never its own message (OPS-32, OPS-35, acceptance 9)', async () => {
  const s = await startSignedIn()
  // A message such a job could carry: a sender and an account ending (made up).
  s.jobs.define('gmail-fetch', async () => {
    throw new SafeError('Made-up sender alerts@example.test, account ending 4321')
  })
  await s.jobs.enqueue('gmail-fetch', { personId: await personOf(s) })
  for (const wait of [0, 1, 2, 4, 8]) {
    s.clock.now += wait * MINUTE
    await s.jobs.tick()
  }
  const status = await statusOf(s)
  expect(status.failedJobs).toEqual([{ job: 'Fetching mail from Gmail', reason: 'It failed on each of its 5 tries.', tries: 5 }])
  expect(JSON.stringify(status)).not.toContain('4321')
  expect(JSON.stringify(status)).not.toContain('alerts@example.test')
})

test('Status is a Full Member\'s: no session gets 401, a Limited Member 403 (APP-15, HH-32)', async () => {
  const s = await startSignedIn()
  const kavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  expect((await s.app.request('/api/status')).status).toBe(401)
  expect((await s.app.request('/api/status', kavi())).status).toBe(403)
})

test('Status shows each target\'s last Snapshot, Document copy and what its check found missing, and each Member\'s Gmail connection as Sources does (OPS-22, OPS-35)', async () => {
  const s = await startSignedIn()
  await s.db.insertInto('backup_target').values({ id: 't1', name: 'Made-up USB disk', folder: 'almirah', added_at: 0, last_snapshot_at: 1_000, last_copy_at: 2_000, checked_at: 3_000, missing: 2 }).execute()
  const person = await s.db.selectFrom('person').select('id').executeTakeFirstOrThrow()
  await s.db.insertInto('gmail_connection').values({ id: 'g1', person_id: person.id, address: 'made-up@example.test', status: 'rejected', connected_at: 0, rejected_at: 5 }).execute()
  const status = await statusOf(s)
  expect(status.targets).toEqual([{ id: 't1', name: 'Made-up USB disk', folder: 'almirah', lastSnapshotAt: 1_000, lastCopyAt: 2_000, failingSince: null, failing: false, checkedAt: 3_000, missing: 2 }])
  const sources: { connections: Status['connections'] } = await (await s.app.request('/api/sources/gmail', s.signedIn())).json()
  const shown = ({ name, address, status }: Status['connections'][number]) => ({ name, address, status })
  expect(status.connections.map(shown)).toEqual(sources.connections.map(shown))
  expect(status.connections).toMatchObject([{ address: 'made-up@example.test', status: 'rejected' }])
})

test('Status shows the running version as /api/version does, the free space where the data is kept, and no prices yet (OPS-30, OPS-35)', async () => {
  const s = await startSignedIn()
  const status = await statusOf(s)
  const { version }: { version: string } = await (await s.app.request('/api/version')).json()
  expect(status.version).toBe(version)
  const disk = await statfs(s.dataDir)
  expect(status.freeBytes).toBeGreaterThan(0)
  expect(Math.abs(status.freeBytes - disk.bavail * disk.bsize)).toBeLessThan(256 * 1024 * 1024)
  expect(status.latestPrices).toBeNull()
})

/** A stand-in for GitHub: answers with `answer()`, and records every request. */
function fakeGitHub(answer: () => Response | Promise<Response> = () => Response.json({ tag_name: 'v0.2.0' })) {
  const requests: { url: string; init: RequestInit | undefined }[] = []
  const fetch = async (url: string, init?: RequestInit) => {
    requests.push({ url, init })
    return answer()
  }
  return { fetch, requests }
}

const checking = async () => {
  const db = await openDatabase({ dataDir: mkdtempSync(join(tmpdir(), 'almirah-')), version: '0.1.0', migrations })
  const clock = { now: Date.parse('2026-12-06T10:00:00Z') }
  return { db, clock, now: () => clock.now }
}

test('release checks are off unless RELEASE_CHECK is on: nothing is sent to GitHub, and Status says so (review of #54 finding 1, OPS-30)', async () => {
  const github = fakeGitHub()
  const { db, now } = await checking()
  for (const setting of [undefined, '', 'off', 'yes', 'ON ']) expect(await releaseFrom(setting, { db, fetch: github.fetch, now })('0.1.0')).toEqual({ releaseCheck: 'off', newerRelease: null })
  expect(github.requests).toEqual([])
  expect(await releaseFrom('on', { db, fetch: github.fetch, now })('0.1.0')).toEqual({ releaseCheck: 'done', newerRelease: '0.2.0' })
  // The only request: GitHub's latest release, named by a generic client, with no version, cookie or install id.
  expect(github.requests.map((r) => r.url)).toEqual(['https://api.github.com/repos/joedomv/almirah/releases/latest'])
  expect(github.requests[0]!.init?.headers).toEqual({ accept: 'application/vnd.github+json', 'user-agent': 'almirah-server' })

  const s = await startSignedIn()
  const status = await statusOf(s)
  expect([status.releaseCheck, status.newerRelease]).toEqual(['off', null])
})

test('the release check asks at most once a day, kept in the database across restarts and shared by Status opened twice at once (review of #54 finding 2, OPS-30)', async () => {
  const github = fakeGitHub()
  const { db, clock, now } = await checking()
  const first = releaseCheck({ db, fetch: github.fetch, now })
  expect(await Promise.all([first('0.1.0'), first('0.1.0')])).toEqual([{ releaseCheck: 'done', newerRelease: '0.2.0' }, { releaseCheck: 'done', newerRelease: '0.2.0' }])
  // A restart, or a second server on the same database: the answer is kept, not asked again.
  const restarted = releaseCheck({ db, fetch: github.fetch, now })
  expect(await restarted('0.2.0')).toEqual({ releaseCheck: 'done', newerRelease: null })
  expect(await restarted('0.10.0')).toEqual({ releaseCheck: 'done', newerRelease: null })
  expect(github.requests).toHaveLength(1)
  clock.now += 24 * 60 * MINUTE
  expect(await restarted('0.1.0')).toEqual({ releaseCheck: 'done', newerRelease: '0.2.0' })
  expect(github.requests).toHaveLength(2)
})

test('a failed release check is kept for a day too: no reload, rate limit or restart asks again sooner (review of #54 finding 2, OPS-30)', async () => {
  let answer = () => new Response('rate limited', { status: 403 })
  const github = fakeGitHub(() => answer())
  const { db, clock, now } = await checking()
  const check = releaseCheck({ db, fetch: github.fetch, now })
  expect(await check('0.1.0')).toEqual({ releaseCheck: 'failed', newerRelease: null })
  clock.now += 23 * 60 * MINUTE
  answer = () => Response.json({ tag_name: 'v0.2.0' })
  expect(await releaseCheck({ db, fetch: github.fetch, now })('0.1.0')).toEqual({ releaseCheck: 'failed', newerRelease: null })
  expect(github.requests).toHaveLength(1)
  clock.now += 60 * MINUTE
  expect(await check('0.1.0')).toEqual({ releaseCheck: 'done', newerRelease: '0.2.0' })
})

test.each([
  ['cannot be reached', () => Promise.reject(new TypeError('fetch failed'))],
  ['answers a tag that is not a version', () => Response.json({ tag_name: '<script>' })],
  ['answers more than it should', () => new Response(JSON.stringify({ tag_name: 'v0.2.0', body: 'x'.repeat(1024 * 1024) }))],
])('the release check fails when GitHub %s (review of #54 finding 3, OPS-30)', async (_what, answer) => {
  const { db, now } = await checking()
  expect(await releaseCheck({ db, fetch: fakeGitHub(answer).fetch, now })('0.1.0')).toEqual({ releaseCheck: 'failed', newerRelease: null })
})

test('a reply over the cap is not read to its end: its body is cancelled (review of #54 finding 3)', async () => {
  let pulled = 0
  let cancelled = false
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++
      controller.enqueue(new Uint8Array(64 * 1024))
    },
    cancel() {
      cancelled = true
    },
  })
  const { db, now } = await checking()
  expect(await releaseCheck({ db, fetch: fakeGitHub(() => new Response(endless)).fetch, now })('0.1.0')).toEqual({ releaseCheck: 'failed', newerRelease: null })
  expect(cancelled).toBe(true)
  expect(pulled).toBeLessThan(10)
})

test('nothing published yet is a check done with nothing newer (OPS-30)', async () => {
  const { db, now } = await checking()
  expect(await releaseCheck({ db, fetch: fakeGitHub(() => new Response('Not Found', { status: 404 })).fetch, now })('0.1.0')).toEqual({ releaseCheck: 'done', newerRelease: null })
})

test('a job whose last try the server stopped in says so (OPS-32, OPS-35)', async () => {
  const s = await startSignedIn()
  await s.db.insertInto('job').values(failedJob('backup-check', null, STOPPED)).execute()
  expect((await statusOf(s)).failedJobs).toEqual([{ job: 'Checking the backup targets', reason: 'The server stopped during its last try.', tries: 5 }])
})

test("a failure of the Almirah's own work shows to every Full Member; one Member's shows only to them and their Guardians (review of #54 finding 4)", async () => {
  const s = await startSignedIn()
  const ravi = await s.join()
  const asha = await personOf(s)
  await s.db.insertInto('job').values([failedJob('backup-snapshot', null), failedJob('gmail-fetch', { personId: asha })]).execute()
  const snapshot = { job: 'Sending the nightly Snapshot', reason: 'It failed on each of its 5 tries.', tries: 5 }
  expect((await statusOf(s)).failedJobs).toEqual([{ job: 'Fetching mail from Gmail', reason: 'It failed on each of its 5 tries.', tries: 5 }, snapshot])
  expect((await statusOf(s, ravi())).failedJobs).toEqual([snapshot])

  // Kavi, a Limited Member whose Guardian is Ravi: Ravi sees Kavi's failures, Asha does not.
  const kavi = await personOf(s, (await s.join('Kavi Example', 'kavi@example.test', 'limited'))())
  await s.db.insertInto('guardian').values({ id: newId(), person_id: kavi, guardian_id: await personOf(s, ravi()) }).execute()
  await s.db.insertInto('job').values(failedJob('gmail-fetch', { personId: kavi })).execute()
  expect((await statusOf(s, ravi())).failedJobs).toHaveLength(2)
  expect((await statusOf(s)).failedJobs).toHaveLength(2)
})

test('every job the server defines is classified for Status, and a job it does not know is never shown, whatever its name (review of #54 findings 4, 12)', async () => {
  const s = await startSignedIn()
  const asha = await personOf(s)
  const names = s.jobs.names()
  expect(names.length).toBeGreaterThan(5)
  // Exactly those: a name with no handler is a stale one that misleads whoever traces a failure (final review, health 13).
  expect([...statusJobs].sort()).toEqual([...names].sort())
  await s.db.insertInto('job').values(names.map((name) => failedJob(name, { personId: asha }))).execute()
  const shown = (await statusOf(s)).failedJobs
  expect(shown).toHaveLength(names.length)
  for (const job of shown) expect(job.job).toMatch(/^[A-Z][a-z]/)

  await s.db.deleteFrom('job').execute()
  await s.db.insertInto('job').values([failedJob('made-up-job', null), failedJob('toString', null), failedJob('__proto__', { personId: asha })]).execute()
  expect((await statusOf(s)).failedJobs).toEqual([])
})

test('Status lists the 20 most recent failures, newest first, and a failure is gone once the same job has succeeded since (review of #54 finding 7)', async () => {
  const s = await startSignedIn()
  const asha = await personOf(s)
  // Every schedule runs on the first tick: done first, so only the job below succeeds afterwards.
  await s.jobs.tick()
  await s.db.insertInto('job').values(failedJob('backup-check', null, STOPPED)).execute()
  await s.db.insertInto('job').values(Array.from({ length: 25 }, () => failedJob('gmail-fetch', { personId: asha }))).execute()
  const listed = (await statusOf(s)).failedJobs
  expect(listed).toHaveLength(20)
  expect(listed.every((job) => job.job === 'Fetching mail from Gmail')).toBe(true)

  // Asha's mail is fetched again: her earlier failures are over. The check's is not.
  s.jobs.define('gmail-fetch', async () => {})
  await s.jobs.enqueue('gmail-fetch', { personId: asha })
  await s.jobs.tick()
  expect((await statusOf(s)).failedJobs).toEqual([{ job: 'Checking the backup targets', reason: 'The server stopped during its last try.', tries: 5 }])
})

test('Status gives each target and connection its id and the target its folder, the Almirah\'s time zone, and whether the job runner is alive (review of #54 findings 9, 10, 11)', async () => {
  const s = await startSignedIn()
  await s.db.insertInto('backup_target').values({ id: 't1', name: 'Made-up USB disk', folder: 'almirah', added_at: 0, last_snapshot_at: null, last_copy_at: null, checked_at: null, missing: null }).execute()
  await s.db.insertInto('gmail_connection').values({ id: 'g1', person_id: await personOf(s), address: 'made-up@example.test', status: 'connected', connected_at: 0 }).execute()
  const stopped: { targets: { id: string; folder: string }[]; connections: { id: string }[]; timeZone: string; jobsRunning: boolean } = await (await s.app.request('/api/status', s.signedIn())).json()
  expect(stopped).toMatchObject({ targets: [{ id: 't1', folder: 'almirah' }], connections: [{ id: 'g1' }], timeZone: 'Asia/Kolkata', jobsRunning: false })
  s.jobs.start(60 * MINUTE)
  try {
    const running: { jobsRunning: boolean } = await (await s.app.request('/api/status', s.signedIn())).json()
    expect(running.jobsRunning).toBe(true)
  } finally {
    s.jobs.stop()
  }
  const backups: { timeZone: string } = await (await s.app.request('/api/backups/targets', s.signedIn())).json()
  expect(backups.timeZone).toBe('Asia/Kolkata')
})

test("a Member's INDmoney check failing, and their INDmoney connection, show to that Member alone: not to a Guardian or anyone else (HLD-23, OPS-35)", async () => {
  const s = await startSignedIn()
  const ravi = await s.join()
  const kavi = await personOf(s, (await s.join('Kavi Example', 'kavi@example.test', 'full'))())
  const asha = await personOf(s)
  await s.db.insertInto('guardian').values({ id: newId(), person_id: asha, guardian_id: await personOf(s, ravi()) }).execute()
  await s.db.insertInto('job').values([failedJob('indmoney-check', { personId: asha }), failedJob('indmoney-check', { personId: kavi })]).execute()
  await s.db.insertInto('indmoney_connection').values({ id: newId(), person_id: asha, status: 'connected', connected_at: 0, checked_at: null, rejected_at: null, issuer: 'https://mcp.indmoney.com', token_endpoint: 'https://mcp.indmoney.com/token', client_id: 'made-up-client' }).execute()
  const mine = await statusOf(s)
  expect(mine.failedJobs).toEqual([{ job: 'Checking your holdings against INDmoney', reason: 'It failed on each of its 5 tries.', tries: 5 }])
  expect(mine.indmoney).toMatchObject({ status: 'connected' })
  const ravis = await statusOf(s, ravi())
  expect(ravis.failedJobs).toEqual([])
  expect(ravis.indmoney).toBeNull()
})
