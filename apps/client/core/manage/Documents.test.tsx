// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { settled } from '../../test-support'
import type { DocumentCalls, DocumentItem, Picked } from '../api'
import { DocumentReview, Documents } from './Documents'

vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: { href: string; children: React.ReactNode; accessibilityLabel: string }) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

afterEach(cleanup)

const statement: DocumentItem = { id: 'd1', name: 'made-up-statement.pdf', type: 'application/pdf', ownerId: 'p1', private: false, state: 'open', source: 'upload', addedAt: 0, pinned: false, hash: '', size: 0 }
const locked: DocumentItem = { id: 'd2', name: 'made-up-locked.pdf', type: 'application/pdf', ownerId: 'p1', private: true, state: 'locked', source: 'gmail', addedAt: 0, pinned: false, hash: '', size: 0 }
const broken: DocumentItem = { ...statement, id: 'd4', name: 'made-up-broken.pdf', state: 'unreadable' }
const picked: Picked = { name: 'made-up-new.pdf', addTo: vi.fn() }

/** Stand-ins for the server calls. Each test overrides what it cares about. */
const calls = (over: Partial<DocumentCalls> = {}): DocumentCalls => ({
  list: vi.fn().mockResolvedValue({ documents: [statement, locked, broken], asVisibleToYou: false }),
  pick: vi.fn().mockResolvedValue(picked),
  onDrop: vi.fn().mockReturnValue(() => {}),
  upload: vi.fn().mockResolvedValue(null),
  givePassword: vi.fn().mockResolvedValue(null),
  open: vi.fn().mockResolvedValue(null),
  pin: vi.fn().mockResolvedValue(null),
  kept: vi.fn().mockResolvedValue({ ids: new Set(), full: false }),
  onKept: vi.fn().mockReturnValue(() => {}),
  ...over,
})

test('each Document says in words whether it is Private and whether it is locked, never by colour alone (APP-23)', async () => {
  render(<Documents calls={calls()} />)
  await settled()
  const open = screen.getByRole('group', { name: 'made-up-statement.pdf' })
  expect(within(open).queryByRole('img', { name: 'Private' })).toBeNull()
  expect(open.textContent).not.toContain('Locked')
  const shut = screen.getByRole('group', { name: 'made-up-locked.pdf' })
  expect(within(shut).getByRole('img', { name: 'Private' })).toBeTruthy()
  expect(shut.textContent).toContain('Locked: give its password below')
  expect(shut.textContent).toContain('From Gmail')
  expect(screen.getByRole('group', { name: 'made-up-broken.pdf' }).textContent).toContain('Not readable: it could not be opened safely')
})

test('a Member chooses a file and uploads it, Private when they say so, and the list shows it (CAP-29)', async () => {
  const c = calls()
  render(<Documents calls={c} />)
  await settled()
  screen.getByRole('group', { name: 'made-up-statement.pdf' })
  vi.mocked(c.list).mockResolvedValue({ documents: [{ ...statement, id: 'd3', name: 'made-up-new.pdf', private: true }], asVisibleToYou: false })
  fireEvent.click(screen.getByRole('switch', { name: 'Private' }))
  fireEvent.click(screen.getByRole('button', { name: 'Choose a file to upload' }))
  await settled()
  screen.getByRole('group', { name: 'made-up-new.pdf' })
  expect(c.upload).toHaveBeenCalledWith(picked, true)
})

test('a file dropped on the screen is uploaded (CAP-29)', async () => {
  const c = calls()
  render(<Documents calls={c} />)
  await settled()
  screen.getByRole('group', { name: 'made-up-statement.pdf' })
  const dropped = vi.mocked(c.onDrop).mock.calls[0]![0]
  dropped(picked)
  await settled()
  expect(c.upload).toHaveBeenCalledWith(picked, false)
})

test('an upload that is refused is said in words', async () => {
  render(<Documents calls={calls({ upload: vi.fn().mockResolvedValue('Only PDF, PNG and JPEG files can be kept.') })} />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Choose a file to upload' }))
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('Not done: Only PDF, PNG and JPEG files can be kept.')
})

test('a locked PDF asks for its password; a wrong one is said in words, a right one opens it (CAP-31)', async () => {
  const c = calls({ givePassword: vi.fn().mockResolvedValueOnce('That password opens none of your locked PDFs.').mockResolvedValueOnce(null) })
  render(<Documents calls={c} />)
  await settled()
  screen.getByRole('group', { name: 'made-up-locked.pdf' })
  fireEvent.change(screen.getByLabelText('Password for your locked PDFs'), { target: { value: 'made-up-wrong' } })
  fireEvent.click(screen.getByRole('button', { name: 'Open locked PDFs' }))
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('Not done: That password opens none of your locked PDFs.')
  vi.mocked(c.list).mockResolvedValue({ documents: [statement, { ...locked, state: 'open' }], asVisibleToYou: false })
  fireEvent.change(screen.getByLabelText('Password for your locked PDFs'), { target: { value: 'made-up-pass' } })
  fireEvent.click(screen.getByRole('button', { name: 'Open locked PDFs' }))
  await settled()
  expect(c.givePassword).toHaveBeenLastCalledWith('made-up-pass')
  expect(within(screen.getByRole('group', { name: 'made-up-locked.pdf' })).queryByText(/Locked/)).toBeNull()
  // Nothing is locked any more, so nothing asks.
  expect(screen.queryByLabelText('Password for your locked PDFs')).toBeNull()
})

test('in Notifications, a locked PDF\'s Review item says what it needs and leads to Manage → Documents (CAP-31, APP-14)', () => {
  render(<DocumentReview item={{ id: 'r1', kind: 'document.needs-password' }} onDecided={vi.fn()} />)
  expect(screen.getByText('A PDF of yours is locked. Give its password to open it.')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Give the password in Documents' }).getAttribute('href')).toBe('/manage/documents')
})

test('a PDF that could not be read says so in Notifications, and asks for no password (CAP-30)', () => {
  render(<DocumentReview item={{ id: 'r2', kind: 'document.unreadable' }} onDecided={vi.fn()} />)
  expect(screen.getByText(/could not be read/)).toBeTruthy()
  expect(screen.queryByRole('link')).toBeNull()
})

test('beside Private, it says that making a statement Private later does not hide what it already put on an Account others see (ADR 0003, #56 review finding 1)', async () => {
  render(<Documents calls={calls()} />)
  await settled()
  expect(screen.getByText('Making a statement Private after it has been read does not hide what it put on an Account others see: change that Account instead.')).toBeTruthy()
})
