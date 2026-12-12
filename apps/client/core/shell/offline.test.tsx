// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import Home from '../../app/index'
import { fakeFetch, settled } from '../../test-support'
import { endSession, me, type Me } from '../api'
import { OfflineNotice } from './Offline'
import { SessionProvider } from './session'

// Acceptance 4 (APP-19, APP-20, APP-23): Home, loaded once, opens again with the server unreachable, says how old it is,
// and nothing on it that changes data can be used. Every value is made up.

vi.mock('expo-router', () => ({
  usePathname: () => '/',
  Link: ({ href, children, accessibilityLabel }: { href: string; children: React.ReactNode; accessibilityLabel?: string }) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

const asha: Me = { member: { name: 'Asha Example', email: 'asha@example.test', role: 'full', personId: 'p-asha', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
const answers: Record<string, unknown> = {
  '/api/me': asha,
  '/api/backups/targets': { state: 'later', passwordSet: false, targets: [], timeZone: 'Asia/Kolkata' },
  '/api/onboarding': { show: true, dismissed: false, steps: [{ key: 'gmail', title: 'Connect Gmail', href: '/manage/sources', state: 'to do', detail: '' }] },
  '/api/people': { people: [{ id: 'p-asha', name: 'Asha Example' }] },
  '/api/finance/net-worth': { onDate: '2026-03-04', currency: 'INR', totalMinor: 4_321_00, stale: 0, fromStatement: 0, unvalued: 0, trend: [{ day: '2026-03-04', valueMinor: 4_321_00 }], asVisibleToYou: false, hasAccounts: true },
  '/api/finance/spending': { totalMinor: 1_200_00, currency: 'INR', asVisibleToYou: false, rows: [] },
  '/api/finance/bills': { bills: [], today: '2026-03-04', reminders: [] },
}
const pathOf = (input: RequestInfo | URL) => new URL(String(input instanceof Request ? input.url : input), 'http://almirah.example.test').pathname
const server = () => fakeFetch(async (input) => (pathOf(input) in answers ? Response.json(answers[pathOf(input)]) : Response.json({ error: 'Not found' }, { status: 404 })))

const shell = () =>
  render(
    <SessionProvider value={{ me: asha, refresh: () => {} }}>
      <OfflineNotice onRetry={() => {}} />
      <Home />
    </SessionProvider>,
  )

beforeEach(() => endSession())
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('with the server unreachable, the last loaded Home opens, says when it was last updated, and every editing control is disabled (acceptance 4)', async () => {
  server()
  await me()
  shell()
  await settled()
  expect(screen.queryByText(/Offline/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Skip Connect Gmail' }).getAttribute('aria-disabled')).not.toBe('true')
  cleanup()

  fakeFetch(() => Promise.reject(new TypeError('Failed to fetch')))
  shell()
  await settled()
  expect(screen.getByText('Net worth: INR 4,321.00')).toBeTruthy()
  expect(screen.getByText(/Offline\. Last updated/)).toBeTruthy()
  expect(screen.getByText(/Nothing can be changed until the server can be reached/)).toBeTruthy()
  const editing = screen.getAllByRole('button').filter((button) => button.getAttribute('aria-label') !== 'Try again')
  expect(editing.map((button) => button.getAttribute('aria-label'))).toContain('Skip Connect Gmail')
  for (const button of editing) expect(button.getAttribute('aria-disabled')).toBe('true')
})
