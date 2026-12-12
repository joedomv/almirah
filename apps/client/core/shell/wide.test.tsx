// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import Root from '../../app/_layout'
import { fakeFetch, settled } from '../../test-support'
import { endSession } from '../api'

// App shell acceptance 10 (APP-5): at 1,200 px the four items are a sidebar beside the screen; on a phone, a bar below it.
// The whole signed-in layout is rendered, as the web app draws it. Every value is made up.

vi.mock('expo-router', () => ({
  usePathname: () => '/',
  Slot: () => <p>A signed-in screen</p>,
  Link: ({ href, children, accessibilityLabel }: { href: string; children: React.ReactNode; accessibilityLabel: string }) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))
vi.mock('expo-camera', () => ({ CameraView: () => null, useCameraPermissions: () => [null, async () => ({ granted: false })] }))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>, SafeAreaView: ({ children, style }: { children: React.ReactNode; style: { flexDirection: string } }) => <div data-direction={style.flexDirection}>{children}</div> }))

const asha = { member: { name: 'Asha', email: 'asha@example.test', role: 'full', personId: 'p-asha', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function at(width: number) {
  await endSession()
  // react-native-web measures the page by the root element, which jsdom gives no size.
  act(() => {
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width })
    window.dispatchEvent(new Event('resize'))
  })
  fakeFetch(async (input) => (new URL(String(input instanceof Request ? input.url : input), 'http://almirah.example.test').pathname === '/api/me' ? Response.json(asha) : Response.json({ items: [] })))
  render(<Root />)
  await settled()
  const sections = screen.getByRole('navigation', { name: 'Sections' })
  const links = Array.from(sections.querySelectorAll('a')).map((link) => link.getAttribute('aria-label'))
  return { links, sections, direction: sections.closest('[data-direction]')!.getAttribute('data-direction') }
}

test('at 1,200 px the four items form a sidebar beside the screen (APP-5, acceptance 10)', async () => {
  const { links, sections, direction } = await at(1200)
  expect(links).toEqual(['Home', 'Ask', 'Notifications', 'Manage'])
  // Laid out in a row, the sidebar first: a column of items down the left of the screen.
  expect(direction).toBe('row')
  expect(getComputedStyle(sections).width).toBe('220px')
  expect(getComputedStyle(sections).flexDirection).not.toBe('row')
})

test('on a phone the same four items are a bar along the bottom (APP-5)', async () => {
  const { links, sections, direction } = await at(390)
  expect(links).toEqual(['Home', 'Ask', 'Notifications', 'Manage'])
  expect(direction).toBe('column-reverse')
  expect(getComputedStyle(sections).flexDirection).toBe('row')
})
