// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { settled } from '../../test-support'
import type { Status as StatusAnswer } from '../api'
import { Status } from './Status'

// Backups' module, whose target lines Status shows, also holds a notice with a link.
vi.mock('expo-router', () => ({ Link: () => null }))

afterEach(cleanup)

const quiet: StatusAnswer = {
  version: '0.1.0',
  releaseCheck: 'done',
  newerRelease: null,
  freeBytes: 12.5 * 1024 ** 3,
  timeZone: 'Asia/Kolkata',
  jobsRunning: true,
  targets: [],
  connections: [],
  indmoney: null,
  failedJobs: [],
  latestPrices: null,
  demo: null,
}

const target = { id: 't1', name: 'Made-up USB disk', folder: '/made-up/almirah', lastSnapshotAt: null, lastCopyAt: null, failingSince: null, failing: false, checkedAt: null, missing: null }

test('Status lists free disk space, each target, each connection, recent failed jobs, the latest prices and the version, each in words (OPS-30, OPS-35, APP-23)', async () => {
  const load = vi.fn().mockResolvedValue({
    ...quiet,
    newerRelease: '0.2.0',
    targets: [
      { ...target, lastSnapshotAt: Date.parse('2026-12-06T21:30:00Z') },
      { ...target, id: 't2', name: 'Made-up drive', folder: 'almirah', failingSince: Date.parse('2026-12-04T10:00:00Z'), failing: true },
    ],
    connections: [{ id: 'g1', name: 'Asha Example', address: 'asha@example.test', status: 'rejected' }],
    failedJobs: [{ job: 'Fetching mail from Gmail', reason: 'It failed on each of its 5 tries.', tries: 5 }],
  } satisfies StatusAnswer)
  render(<Status load={load} />)
  await settled()
  screen.getByText('Free disk space: 12.5 GB')
  const disk = within(screen.getByRole('group', { name: 'Made-up USB disk: /made-up/almirah' }))
  disk.getByText(/^Last snapshot: /)
  disk.getByText('No Document copied yet')
  const drive = within(screen.getByRole('group', { name: 'Made-up drive: almirah' }))
  drive.getByText('Failing for over a day')
  drive.getByText('No snapshot yet')
  screen.getByText('Gmail, Asha Example (asha@example.test): needs connecting again')
  screen.getByText('Your INDmoney: not connected.')
  screen.getByText('Recent failed jobs')
  screen.getByText('Fetching mail from Gmail failed. It failed on each of its 5 tries.')
  screen.getByText('No prices yet.')
  screen.getByText('Version 0.1.0.')
  screen.getByText('Version 0.2.0 is out. Nothing updates by itself: to upgrade, run docker compose pull, then docker compose up -d.')
})

test('Status says when all is quiet, and when the release check failed (OPS-30, OPS-35)', async () => {
  render(<Status load={vi.fn().mockResolvedValue({ ...quiet, releaseCheck: 'failed', latestPrices: '2026-12-09' })} />)
  await settled()
  screen.getByText('No backup target yet.')
  screen.getByText('No Gmail connected.')
  screen.getByText('No job has failed recently.')
  screen.getByText('Latest prices: 2026-12-09')
  screen.getByText('The last check for a newer release did not get an answer from GitHub. It is tried again a day later.')
})

test('with release checks off, Status says so, how to turn them on, and what that sends (review of #54 finding 1, OPS-30)', async () => {
  render(<Status load={vi.fn().mockResolvedValue({ ...quiet, releaseCheck: 'off' })} />)
  await settled()
  screen.getByText(
    'Checking for a newer release is off. To turn it on, set RELEASE_CHECK=on in .env and restart the Almirah. It then sends one request a day to GitHub, which sees this server\'s address and the time, and nothing else.',
  )
})

test('Status shows times in the Almirah\'s time zone, and names it, whatever the device\'s (review of #54 finding 9)', async () => {
  // 21:30 UTC on 6 December is 03:00 on 7 December in India.
  render(<Status load={vi.fn().mockResolvedValue({ ...quiet, targets: [{ ...target, lastSnapshotAt: Date.parse('2026-12-06T21:30:00Z') }] })} />)
  await settled()
  expect(screen.getByText(/^Last snapshot: /).textContent).toMatch(/7.*2026.*\(Asia\/Kolkata\)$/)
})

test('Status warns in words when the job runner is not running (review of #54 finding 10, OPS-34)', async () => {
  render(<Status load={vi.fn().mockResolvedValue({ ...quiet, jobsRunning: false })} />)
  await settled()
  screen.getByText('Background jobs are not running: nothing has moved for over ten minutes. Restart the Almirah; if it happens again, look at its log.')
})

test('two targets with one name are both shown, told apart by their folders (review of #54 finding 11)', async () => {
  render(<Status load={vi.fn().mockResolvedValue({ ...quiet, targets: [target, { ...target, id: 't2', folder: '/made-up/other' }] })} />)
  await settled()
  screen.getByRole('group', { name: 'Made-up USB disk: /made-up/almirah' })
  screen.getByRole('group', { name: 'Made-up USB disk: /made-up/other' })
})

test('Status scrolls, so a large text size never hides its end (review of #54 finding 8, APP-23)', async () => {
  const { container } = render(<Status load={vi.fn().mockResolvedValue(quiet)} />)
  await settled()
  screen.getByText('Version 0.1.0.')
  // react-native-web draws a ScrollView as a box that scrolls.
  expect([...container.querySelectorAll('div')].some((div) => /scroll|auto/.test(getComputedStyle(div).overflowY))).toBe(true)
})

test('Status says so when it cannot be loaded', async () => {
  render(<Status load={vi.fn().mockRejectedValue(new Error())} />)
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('Not done: Status could not be loaded. Try again.')
})

test('Status says when the Almirah is a demo (review finding 1)', async () => {
  render(<Status load={vi.fn().mockResolvedValue({ ...quiet, demo: 'Demo Almirah: made-up family' } satisfies StatusAnswer)} />)
  await settled()
  expect(screen.getByText('Demo Almirah: made-up family. Its people and money are made up; for real data, start a fresh Almirah.')).toBeTruthy()
})

test("Status shows the Member's own INDmoney connection in words, and nobody else's (OPS-35, HLD-23)", async () => {
  render(<Status load={vi.fn().mockResolvedValue({ ...quiet, indmoney: { id: 'i1', status: 'rejected', checkedAt: null } } satisfies StatusAnswer)} />)
  await settled()
  screen.getByText('Your INDmoney: needs connecting again')
})
