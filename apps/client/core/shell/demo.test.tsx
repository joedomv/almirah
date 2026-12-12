// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import Root from '../../app/_layout'
import { fakeFetch, settled } from '../../test-support'
import { endSession } from '../api'

// Review finding 1: a demo Almirah says so on every screen, in words a screen reader reads. Every value is made up.

vi.mock('expo-router', () => ({
  usePathname: () => '/',
  Slot: () => <p>A signed-in screen</p>,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))
vi.mock('expo-camera', () => ({ CameraView: () => null, useCameraPermissions: () => [null, async () => ({ granted: false })] }))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>, SafeAreaView: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))

const asha = { member: { name: 'Asha', email: 'asha@example.test', role: 'full', personId: 'p-asha', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' }, demo: true }
const pathOf = (input: RequestInfo | URL) => new URL(String(input instanceof Request ? input.url : input), 'http://almirah.example.test').pathname

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function shown(signedIn: boolean) {
  await endSession()
  fakeFetch(async (input) => {
    const path = pathOf(input)
    if (path === '/api/version') return Response.json({ version: '0.1.0', demo: true })
    if (path === '/api/me') return signedIn ? Response.json(asha) : Response.json({ error: 'Not signed in' }, { status: 401 })
    return Response.json({ error: 'Not found' }, { status: 404 })
  })
  render(<Root />)
  await settled()
}

test('signed in, every screen says the data is a made-up demo', async () => {
  await shown(true)
  expect(screen.getByText('A signed-in screen')).toBeTruthy()
  expect(screen.getByRole('note', { name: 'Demo Almirah: made-up family' }).textContent).toBe('Demo Almirah: made-up family')
})

test('so does the sign-in screen', async () => {
  await shown(false)
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy()
  expect(screen.getByRole('note', { name: 'Demo Almirah: made-up family' })).toBeTruthy()
})
