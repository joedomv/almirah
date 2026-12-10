// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import type { Me } from '../../core/api'
import { SessionProvider } from '../../core/shell/session'

// CAT-27: what the iOS app schedules, and that nothing of it outlives the session it was made in (review findings 3 and 12).

const scheduled = vi.hoisted(() => [] as unknown[][])
vi.mock('expo-router', () => ({ usePathname: () => '/' }))
vi.mock('../../core/device', async (original: () => Promise<object>) => ({ ...(await original()), scheduleReminders: async (list: unknown[]) => void scheduled.push(list) }))
const { BillReminders } = await import('./BillReminders')
const { remindersChanged } = await import('./reminders')

const me = (personId: string): Me => ({ member: { name: personId, email: `${personId}@example.test`, role: 'full', personId, totp: false, guardians: [] }, almirah: { name: 'Made-up family', homeCurrency: 'INR' } })
const signedIn = (personId: string) => (
  <SessionProvider value={{ me: me(personId), refresh: () => undefined }}>
    <BillReminders />
  </SessionProvider>
)

/**
 * Answers each Bills request when told, with one reminder numbered in the order answered. A request reaches the made-up
 * server only when told, so settled() never waits for one still held.
 */
function server() {
  const waiting: (() => void)[] = []
  let answered = 0
  fakeFetch(async () => Response.json({ today: '2026-12-06', bills: [], reminders: [{ id: `r${++answered}`, at: '2099-01-01T03:30:00.000Z' }] }))
  const reply = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    await new Promise<void>((resolve) => waiting.push(resolve))
    return reply(input, init)
  })
  return {
    answer: async (i: number) => {
      await settled()
      expect(waiting[i]).toBeDefined()
      await act(async () => waiting[i]!())
    },
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  scheduled.length = 0
})

test('signing out clears what was scheduled, and an answer that comes after never puts it back (review finding 3)', async () => {
  const { answer } = server()
  const { rerender, unmount } = render(signedIn('asha'))
  await answer(0)
  await settled()
  expect(scheduled).toEqual([[{ id: 'r1', at: '2099-01-01T03:30:00.000Z', title: 'A Bill is due' }]])
  // Another Member signs in on this phone while a refresh is on its way.
  act(() => remindersChanged())
  rerender(signedIn('ravi'))
  await answer(1)
  await answer(2)
  unmount()
  await settled()
  expect(scheduled.at(-1)).toEqual([])
  expect(scheduled.slice(1)).toEqual([[], [{ id: 'r3', at: '2099-01-01T03:30:00.000Z', title: 'A Bill is due' }], []])
})
