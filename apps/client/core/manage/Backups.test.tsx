// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { settled } from '../../test-support'
import type { BackupCalls, BackupStatus, BackupTarget } from '../api'
import { BackupNotice, Backups } from './Backups'

vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: { href: string; children: React.ReactNode; accessibilityLabel: string }) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

afterEach(cleanup)

const disk: BackupTarget = { id: 't1', name: 'Made-up USB disk', folder: '/made-up/almirah', lastSnapshotAt: Date.parse('2026-12-06T21:30:00Z'), lastCopyAt: null, failingSince: null, failing: false, checkedAt: null, missing: null }
const drive: BackupTarget = { ...disk, id: 't2', name: 'Made-up drive', lastSnapshotAt: null, failingSince: Date.parse('2026-12-04T10:00:00Z'), failing: true, checkedAt: Date.parse('2026-12-05T10:00:00Z'), missing: 2 }

/** Stand-ins for the server calls. Each test overrides what it cares about. */
const calls = (status: BackupStatus, over: Partial<BackupCalls> = {}): BackupCalls => ({
  load: vi.fn().mockResolvedValue(status),
  later: vi.fn().mockResolvedValue(null),
  setPassword: vi.fn().mockResolvedValue(null),
  addTarget: vi.fn().mockResolvedValue(null),
  removeTarget: vi.fn().mockResolvedValue(null),
  runNow: vi.fn().mockResolvedValue(null),
  ...over,
})

test('the backup password is set once, only after the Member says they saved it, and is never shown again (OPS-16)', async () => {
  const c = calls({ state: 'none', passwordSet: false, targets: [], timeZone: 'Asia/Kolkata' })
  render(<Backups calls={c} />)
  await settled()
  const field = screen.getByLabelText('Backup password')
  fireEvent.change(field, { target: { value: 'made-up backup words' } })
  const save = screen.getByRole('button', { name: 'Set the backup password' })
  expect(save.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(screen.getByRole('switch', { name: 'I have saved this password somewhere safe, such as a password manager' }))
  vi.mocked(c.load).mockResolvedValue({ state: 'none', passwordSet: true, targets: [], timeZone: 'Asia/Kolkata' })
  fireEvent.click(save)
  await settled()
  screen.getByText(/The backup password is set\. It is never shown again/)
  expect(c.setPassword).toHaveBeenCalledWith('made-up backup words')
  expect(screen.queryByLabelText('Backup password')).toBeNull()
})

test('a target is added from its rclone configuration only once the password is set (OPS-14, OPS-15)', async () => {
  const c = calls({ state: 'none', passwordSet: false, targets: [], timeZone: 'Asia/Kolkata' })
  const { unmount } = render(<Backups calls={c} />)
  await settled()
  expect(screen.getByRole('button', { name: 'Add the target' }).getAttribute('aria-disabled')).toBe('true')
  unmount()

  const ready = calls({ state: 'none', passwordSet: true, targets: [], timeZone: 'Asia/Kolkata' })
  render(<Backups calls={ready} />)
  await settled()
  fireEvent.change(screen.getByLabelText('Name of the target'), { target: { value: 'Made-up USB disk' } })
  fireEvent.change(screen.getByLabelText('Folder on the target'), { target: { value: '/made-up/almirah' } })
  fireEvent.change(screen.getByLabelText('The remote, as rclone config shows it'), { target: { value: 'type = local' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add the target' }))
  await settled()
  expect(ready.addTarget).toHaveBeenCalledWith({ name: 'Made-up USB disk', folder: '/made-up/almirah', config: 'type = local' })
})

test('each target says in words how it is doing, never by colour alone, and can be removed (APP-23, OPS-23, OPS-35)', async () => {
  const c = calls({ state: 'ready', passwordSet: true, targets: [disk, drive], timeZone: 'Asia/Kolkata' })
  render(<Backups calls={c} />)
  await settled()
  const working = screen.getByRole('group', { name: 'Made-up USB disk' })
  expect(working.textContent).toContain('Working')
  expect(working.textContent).toContain('No Document copied yet')
  const failing = screen.getByRole('group', { name: 'Made-up drive' })
  expect(failing.textContent).toContain('Failing for over a day')
  expect(failing.textContent).toContain('No snapshot yet')
  expect(failing.textContent).toContain('2 Documents missing from it')
  fireEvent.click(screen.getByRole('button', { name: 'Back up now' }))
  await settled()
  expect(c.runNow).toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Back up now' }).getAttribute('aria-disabled')).not.toBe('true')
  fireEvent.click(within(failing).getByRole('button', { name: 'Remove Made-up drive' }))
  await settled()
  expect(c.removeTarget).toHaveBeenCalledWith('t2', false)
})

test('"later" is offered until backups are set up (APP-26)', async () => {
  const c = calls({ state: 'none', passwordSet: false, targets: [], timeZone: 'Asia/Kolkata' })
  render(<Backups calls={c} />)
  vi.mocked(c.load).mockResolvedValue({ state: 'later', passwordSet: false, targets: [], timeZone: 'Asia/Kolkata' })
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Set up backups later' }))
  await settled()
  screen.getByText(/You chose to set up backups later/)
  expect(c.later).toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: 'Set up backups later' })).toBeNull()
})

test('Home warns while backups are not set up, and tells of a target failing for a day; with all well it says nothing (APP-26, OPS-23)', async () => {
  const { unmount } = render(<BackupNotice load={async () => ({ state: 'later', passwordSet: false, targets: [], timeZone: 'Asia/Kolkata' })} />)
  await settled()
  expect(screen.getByRole('link', { name: 'Set up backups' }).getAttribute('href')).toBe('/manage/backups')
  expect(screen.getByText(/Backups are not set up/)).toBeTruthy()
  unmount()

  const second = render(<BackupNotice load={async () => ({ state: 'ready', passwordSet: true, targets: [disk, drive], timeZone: 'Asia/Kolkata' })} />)
  await settled()
  screen.getByText(/Backing up to Made-up drive has failed for over a day/)
  expect(screen.getByText(/2 Documents are missing from Made-up drive/)).toBeTruthy()
  second.unmount()

  // All well renders nothing, so the answer is given by hand: the check comes after it was asked for and answered.
  let answer = (_: BackupStatus) => {}
  const load = vi.fn(() => new Promise<BackupStatus>((resolve) => (answer = resolve)))
  const { container } = render(<BackupNotice load={load} />)
  expect(load).toHaveBeenCalled()
  await act(async () => answer({ state: 'ready', passwordSet: true, targets: [disk], timeZone: 'Asia/Kolkata' }))
  await settled()
  expect(container.textContent).toBe('')
})

test('the password step and the restore instructions say a Snapshot holds everyone\'s records, Private ones too, and the master key (review finding 13, OPS-16)', async () => {
  render(<Backups calls={calls({ state: 'none', passwordSet: false, targets: [], timeZone: 'Asia/Kolkata' })} />)
  await settled()
  const field = screen.getByLabelText('Backup password')
  const said = 'A Snapshot holds every Member\'s records, Private ones included, and the master key: anyone with the backup password and access to a target can restore the whole Almirah.'
  expect(screen.getAllByText(new RegExp(said.replace(/[.:]/g, '\\$&'))).length).toBe(2)
  // Said before the Member confirms they saved it.
  const first = screen.getAllByText(new RegExp(said.replace(/[.:]/g, '\\$&')))[0]!
  expect(first.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('the last target is removed together with choosing "later", and the button says so (final review, privacy 9)', async () => {
  const c = calls({ state: 'ready', passwordSet: true, targets: [disk], timeZone: 'Asia/Kolkata' })
  render(<Backups calls={c} />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Remove Made-up USB disk and set up backups later' }))
  await settled()
  expect(c.removeTarget).toHaveBeenCalledWith('t1', true)
})
