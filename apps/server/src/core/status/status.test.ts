import { expect, test } from 'vitest'
import { SafeError } from '../safe-error.ts'
import { STOPPED } from '../jobs/jobs.ts'
import { startSignedIn } from '../../test-support.ts'
import { newId } from '../db/id.ts'
import { releaseCheck } from './status.ts'
import { statfs } from 'node:fs/promises'

const MINUTE = 60_000

/** What `GET /api/status` answers, as far as these tests read it. */
type Status = {
  version: string
  newerRelease: string | null
  releaseChecked: boolean
  freeBytes: number
  targets: { name: string; lastSnapshotAt: number | null; lastCopyAt: number | null }[]
  connections: { name: string; address: string; status: string }[]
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
  expect(status.targets).toEqual([{ name: 'Made-up USB disk', lastSnapshotAt: 1_000, lastCopyAt: 2_000, failingSince: null, failing: false, checkedAt: 3_000, missing: 2 }])
  const sources: { connections: Status['connections'] } = await (await s.app.request('/api/sources/gmail', s.signedIn())).json()
  expect(status.connections).toEqual(sources.connections.map(({ name, address, status }) => ({ name, address, status })))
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
  // A test server never asks GitHub: the release is "not checked".
  expect(status.releaseChecked).toBe(false)
  expect(status.newerRelease).toBeNull()
})

test('the release check asks GitHub for the latest release at most once a day, and says only whether it is newer (OPS-30)', async () => {
  const asked: string[] = []
  let tag = 'v0.2.0'
  const fake = async (url: string | URL | Request) => {
    asked.push(String(url))
    return Response.json({ tag_name: tag })
  }
  const clock = { now: 0 }
  const check = releaseCheck(fake, () => clock.now)
  expect(await check('0.1.0')).toEqual({ releaseChecked: true, newerRelease: '0.2.0' })
  expect(await check('0.2.0')).toEqual({ releaseChecked: true, newerRelease: null })
  expect(await check('0.10.0')).toEqual({ releaseChecked: true, newerRelease: null })
  expect(asked).toEqual(['https://api.github.com/repos/joedomv/almirah/releases/latest'])
  tag = 'v0.11.0'
  clock.now += 24 * 60 * MINUTE
  expect(await check('0.10.0')).toEqual({ releaseChecked: true, newerRelease: '0.11.0' })
  expect(asked).toHaveLength(2)
})

test('the release check says "not checked" when GitHub cannot be reached or answers nonsense, and nothing is published yet is not newer (OPS-30)', async () => {
  const down = releaseCheck(async () => Promise.reject(new TypeError('fetch failed')), () => 0)
  expect(await down('0.1.0')).toEqual({ releaseChecked: false, newerRelease: null })
  const odd = releaseCheck(async () => Response.json({ tag_name: '<script>' }), () => 0)
  expect(await odd('0.1.0')).toEqual({ releaseChecked: false, newerRelease: null })
  const none = releaseCheck(async () => new Response('Not Found', { status: 404 }), () => 0)
  expect(await none('0.1.0')).toEqual({ releaseChecked: true, newerRelease: null })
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
