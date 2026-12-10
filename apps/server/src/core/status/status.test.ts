import { expect, test } from 'vitest'
import { SafeError } from '../safe-error.ts'
import { startSignedIn } from '../../test-support.ts'

const MINUTE = 60_000

/** What `GET /api/status` answers, as far as these tests read it. */
type Status = {
  version: string
  newerRelease: string | null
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
