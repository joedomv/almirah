// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import Root from '../../app/_layout'
import { fakeFetch, settled } from '../../test-support'
import { api, endSession, safety } from '../api'

// APP-22, #63 review findings 3 and 4: a session ends on this device in one way, which takes the signed-in screens down
// at once, and an offline sign-out says in words what was done and what was not. Every value is made up.

vi.mock('expo-router', () => ({
  usePathname: () => '/',
  Slot: () => <p>A signed-in screen</p>,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))

// The camera belongs to the device too; these tests never scan.
vi.mock('expo-camera', () => ({ CameraView: () => null, useCameraPermissions: () => [null, async () => ({ granted: false })] }))
// The safe areas belong to the device; on the web they are plain boxes.
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>, SafeAreaView: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))

const asha = { member: { name: 'Asha', email: 'asha@example.test', role: 'full', personId: 'p-asha', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
const pathOf = (input: RequestInfo | URL) => new URL(String(input instanceof Request ? input.url : input), 'http://almirah.example.test').pathname
let signedIn = true
const server = () =>
  fakeFetch(async (input) => {
    const path = pathOf(input)
    if (!signedIn) return Response.json({ error: 'Not signed in' }, { status: 401 })
    if (path === '/api/me') return Response.json(asha)
    return Response.json({ error: 'Not found' }, { status: 404 })
  })

beforeEach(async () => {
  signedIn = true
  await endSession()
  server()
  render(<Root />)
  await settled()
  expect(screen.getByText('A signed-in screen')).toBeTruthy()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('a 401 from any request takes the signed-in screens down at once (#63 review finding 3)', async () => {
  signedIn = false
  await api().api.finance.accounts.$get()
  await settled()
  expect(screen.queryByText('A signed-in screen')).toBeNull()
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
})

test('signing out with the server unreachable says what was done on this device and that the session still exists on the server (#63 review finding 4)', async () => {
  fakeFetch(() => Promise.reject(new TypeError('Failed to fetch')))
  await safety.signOut()
  await settled()
  expect(screen.queryByText('A signed-in screen')).toBeNull()
  expect(screen.getByText(/erased from this device/)).toBeTruthy()
  expect(screen.getByText(/still exists on the server/)).toBeTruthy()
  expect(screen.getByText(/Closing this tab does not end it/)).toBeTruthy()
})
