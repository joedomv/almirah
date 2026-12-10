import { expect, test } from 'vitest'
import { SafeError } from '../safe-error.ts'
import { STOPPED } from '../jobs/jobs.ts'
import { startSignedIn } from '../../test-support.ts'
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
  await s.jobs.enqueue('gmail-fetch', {})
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

test('a job whose last try the server stopped in says so, and a job Status does not know is "A background job" (OPS-32, OPS-35)', async () => {
  const s = await startSignedIn()
  // As the runner leaves them: one cut off by a stop in its fifth try, one failed by its own error.
  await s.db.insertInto('job').values([
    { id: 'j1', name: 'backup-check', payload: 'null', run_at: 0, attempts: 5, status: 'failed', error: STOPPED },
    { id: 'j2', name: 'made-up-job', payload: 'null', run_at: 0, attempts: 5, status: 'failed', error: 'TypeError' },
  ]).execute()
  expect((await statusOf(s)).failedJobs).toEqual([
    { job: 'Checking the backup targets', reason: 'The server stopped during its last try.', tries: 5 },
    { job: 'A background job', reason: 'It failed on each of its 5 tries.', tries: 5 },
  ])
})
