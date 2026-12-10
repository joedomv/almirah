// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { Status as StatusAnswer } from '../api'
import { Status } from './Status'

// Backups' module, whose target lines Status shows, also holds a notice with a link.
vi.mock('expo-router', () => ({ Link: () => null }))

afterEach(cleanup)

const quiet: StatusAnswer = {
  version: '0.1.0',
  releaseChecked: true,
  newerRelease: null,
  freeBytes: 12.5 * 1024 ** 3,
  targets: [],
  connections: [],
  failedJobs: [],
  latestPrices: null,
}

test('Status lists free disk space, each target, each connection, failed jobs, the latest prices and the version, each in words (OPS-30, OPS-35, APP-23)', async () => {
  const load = vi.fn().mockResolvedValue({
    ...quiet,
    newerRelease: '0.2.0',
    targets: [
      { name: 'Made-up USB disk', lastSnapshotAt: Date.parse('2026-12-06T21:30:00Z'), lastCopyAt: null, failingSince: null, failing: false, checkedAt: null, missing: null },
      { name: 'Made-up drive', lastSnapshotAt: null, lastCopyAt: null, failingSince: Date.parse('2026-12-04T10:00:00Z'), failing: true, checkedAt: null, missing: null },
    ],
    connections: [{ name: 'Asha Example', address: 'asha@example.test', status: 'rejected' }],
    failedJobs: [{ job: 'Fetching mail from Gmail', reason: 'It failed on each of its 5 tries.', tries: 5 }],
  } satisfies StatusAnswer)
  render(<Status load={load} />)
  await screen.findByText('Free disk space: 12.5 GB')
  const disk = within(screen.getByRole('group', { name: 'Made-up USB disk' }))
  disk.getByText(/^Last snapshot: /)
  disk.getByText('No Document copied yet')
  const drive = within(screen.getByRole('group', { name: 'Made-up drive' }))
  drive.getByText('Failing for over a day')
  drive.getByText('No snapshot yet')
  screen.getByText('Gmail, Asha Example (asha@example.test): needs connecting again')
  screen.getByText('No INDmoney connection.')
  screen.getByText('Fetching mail from Gmail failed. It failed on each of its 5 tries.')
  screen.getByText('No prices yet.')
  screen.getByText('Version 0.1.0.')
  screen.getByText('Version 0.2.0 is out. Nothing updates by itself: to upgrade, run docker compose pull, then docker compose up -d.')
})

test('Status says when all is quiet, and when the release could not be checked (OPS-30, OPS-35)', async () => {
  render(<Status load={vi.fn().mockResolvedValue({ ...quiet, releaseChecked: false, latestPrices: '2026-12-09' })} />)
  await screen.findByText('No backup target yet.')
  screen.getByText('No Gmail connected.')
  screen.getByText('No job has failed.')
  screen.getByText('Latest prices: 2026-12-09')
  screen.getByText('Whether a newer release exists could not be checked.')
})

test('Status says so when it cannot be loaded', async () => {
  render(<Status load={vi.fn().mockRejectedValue(new Error())} />)
  expect((await screen.findByRole('alert')).textContent).toBe('Not done: Status could not be loaded. Try again.')
})
