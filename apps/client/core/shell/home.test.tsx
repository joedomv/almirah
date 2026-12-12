// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Text } from 'react-native'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import type { Me } from '../api'
import { Home } from './Home'
import { SessionProvider } from './session'

// APP-8, APP-18, acceptance 1: Home shows one card for each compiled-in Area, for the chosen scope, and knows none of them.

vi.mock('expo-router', () => ({ usePathname: () => '/', Link: ({ children }: { children: React.ReactNode }) => <>{children}</> }))

const asha: Me = { member: { name: 'Asha Example', email: 'asha@example.test', role: 'limited', personId: 'p-asha', totp: false, guardians: [] }, almirah: { name: '', homeCurrency: 'INR' } }
const madeUpArea = (name: string) => ({ name, Card: ({ personId }: { personId?: string }) => <Text>{`${name} card for ${personId ?? 'everyone'}`}</Text> })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('a second Area registered in a test adds its card to Home, and choosing a Person changes both (APP-18, acceptance 1 and 2)', async () => {
  fakeFetch(async (input) => (String(input instanceof Request ? input.url : input).endsWith('/api/people') ? Response.json({ people: [{ id: 'p-ravi', name: 'Ravi Example' }] }) : Response.json({ error: 'Not found' }, { status: 404 })))
  render(
    <SessionProvider value={{ me: asha, refresh: () => {} }}>
      <Home areas={[madeUpArea('Made-up money'), madeUpArea('Made-up health')]} />
    </SessionProvider>,
  )
  await settled()
  expect(screen.getByText('Made-up money card for everyone')).toBeTruthy()
  expect(screen.getByText('Made-up health card for everyone')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Ravi Example' }))
  expect(screen.getByText('Made-up money card for p-ravi')).toBeTruthy()
  expect(screen.getByText('Made-up health card for p-ravi')).toBeTruthy()
})
