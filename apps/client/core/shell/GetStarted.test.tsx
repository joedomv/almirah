// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { settled } from '../../test-support'
import type { Onboarding, OnboardingCalls } from '../api'
import { GetStarted } from './GetStarted'

vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: { href: string; children: React.ReactNode; accessibilityLabel: string }) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

afterEach(cleanup)

const card: Onboarding = {
  show: true,
  dismissed: false,
  steps: [
    { key: 'backups', title: 'Set up backups', href: '/manage/backups', state: 'to do', detail: 'You chose "later".' },
    { key: 'gmail', title: 'Connect Gmail', href: '/manage/sources', state: 'done', detail: 'Your Gmail is connected.' },
    { key: 'history', title: 'Load history', href: '/manage/sources', state: 'to do', detail: 'Loading in the background: 1,204 messages handled so far.' },
  ],
}

const calls = (loaded: Onboarding, over: Partial<OnboardingCalls> = {}): OnboardingCalls => ({ load: vi.fn().mockResolvedValue(loaded), change: vi.fn().mockResolvedValue(loaded), ...over })

test('each step links to the screen that does it, and says its state in words, not colour alone (APP-23, APP-24, APP-30)', async () => {
  render(<GetStarted calls={calls(card)} home />)
  await settled()
  const list = screen.getByRole('list', { name: 'Get started' })
  const links = within(list).getAllByRole('link')
  expect(links.map((link) => [link.getAttribute('aria-label'), link.getAttribute('href')])).toEqual([
    ['Set up backups: to do', '/manage/backups'],
    ['Connect Gmail: done', '/manage/sources'],
    ['Load history: to do', '/manage/sources'],
  ])
  expect(within(list).getByText('Loading in the background: 1,204 messages handled so far.')).toBeTruthy()
})

test('any step but backups can be skipped, and the card can be dismissed (APP-25)', async () => {
  // Skipped, history is no longer to do, and the card stays for backups (APP-25); dismissed, it goes.
  const skipped = { ...card, steps: card.steps.map((step) => (step.key === 'history' ? { ...step, state: 'skipped' as const } : step)) }
  const c = calls(card, { change: vi.fn().mockResolvedValueOnce(skipped).mockResolvedValue({ ...skipped, show: false, dismissed: true }) })
  render(<GetStarted calls={c} home />)
  await settled()
  screen.getByRole('list', { name: 'Get started' })
  expect(screen.queryByRole('button', { name: 'Skip Set up backups' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Skip Connect Gmail' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Skip Load history' }))
  // One step's skip, never the whole list rebuilt from what is shown (#55 review finding 4).
  await settled()
  expect(c.change).toHaveBeenCalledWith({ skip: 'history' })
  expect(screen.getByRole('button', { name: 'Undo skipping Load history' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss Get started' }))
  await settled()
  expect(c.change).toHaveBeenCalledWith({ dismissed: true })
  expect(screen.queryByRole('list', { name: 'Get started' })).toBeNull()
})

test('dismissed, the card is gone from Home and reopened from Manage (APP-25)', async () => {
  const gone = { ...card, show: false, dismissed: true }
  const hidden = calls(gone)
  const { unmount } = render(<GetStarted calls={hidden} home />)
  await settled()
  expect(hidden.load).toHaveBeenCalled()
  expect(screen.queryByRole('list', { name: 'Get started' })).toBeNull()
  unmount()
  const c = calls(gone, { change: vi.fn().mockResolvedValue(card) })
  render(<GetStarted calls={c} />)
  await settled()
  screen.getByRole('list', { name: 'Get started' })
  fireEvent.click(screen.getByRole('button', { name: 'Show Get started on Home' }))
  await settled()
  expect(c.change).toHaveBeenCalledWith({ dismissed: false })
})

test('a skipped step can be un-skipped, by itself (APP-25, #55 review finding 4)', async () => {
  const skipped = { ...card, steps: card.steps.map((step) => (step.key === 'history' ? { ...step, state: 'skipped' as const } : step)) }
  const c = calls(skipped)
  render(<GetStarted calls={c} home />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Undo skipping Load history' }))
  await settled()
  expect(c.change).toHaveBeenCalledWith({ unskip: 'history' })
})
