import type { AppType } from '@almirah/server'
import { expoClient } from '@better-auth/expo/client'
import { createAuthClient } from 'better-auth/react'
import * as SecureStore from 'expo-secure-store'
import { hc } from 'hono/client'
import { Platform } from 'react-native'
import type { ServerLink } from './sign-in/serverLink'
import type { SetupFields } from './sign-in/Setup'

// The one place the client reaches the server (APP-3). Types come from the server's routes.
const native = Platform.OS !== 'web'
const SERVER_KEY = 'almirah.server'

// The web app is served by its server. The iOS app is told its server (APP-2).
let server = native ? '' : window.location.origin
let auth = connect()

function connect() {
  // HH-9: on iOS this keeps the session in the Keychain. On the web it is the server's HTTP-only cookie.
  return createAuthClient({ baseURL: server || 'https://not-connected.invalid', plugins: [expoClient({ scheme: 'almirah', storagePrefix: 'almirah', storage: SecureStore })] })
}

const api = () =>
  hc<AppType>(server, {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) =>
      native
        ? fetch(input, { ...init, credentials: 'omit', headers: { ...(init?.headers as Record<string, string>), cookie: await auth.getCookie() } })
        : fetch(input, init),
  })

/** True when the app knows its server. */
export async function loadServer(): Promise<boolean> {
  if (native && !server) {
    const saved = await SecureStore.getItemAsync(SERVER_KEY)
    if (saved) useServer(JSON.parse(saved))
  }
  return server !== ''
}

export function useServer(link: ServerLink): void {
  server = link.server
  auth = connect()
  // The public key is kept with the address, for checking the server later.
  void SecureStore.setItemAsync(SERVER_KEY, JSON.stringify({ server: link.server, publicKey: link.publicKey }))
}

export interface Me {
  member: { name: string; email: string; role: string }
  almirah: { name: string; homeCurrency: string }
}

/** Who is signed in on this device, or null. Throws when the server cannot be reached. */
export async function me(): Promise<Me | null> {
  const res = await api().api.me.$get()
  return res.ok ? await res.json() : null
}

/** Null when it worked, or what went wrong. */
export async function signIn(email: string, password: string): Promise<string | null> {
  const { error } = await auth.signIn.email({ email, password })
  if (!error) return null
  return error.status === 401 ? 'The email or password is not right.' : (error.message ?? 'The server could not be reached.')
}

/** First run from the app (HH-6): creates the Almirah and the first Member, then signs in. */
export async function setUp(token: string, fields: SetupFields): Promise<string | null> {
  const res = await fetch(`${server}/setup`, {
    method: 'POST',
    credentials: 'omit',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token, ...fields }).toString(),
  })
  if (res.status === 404) return 'This Almirah is already set up. Sign in instead.'
  if (!res.ok) return ((await res.json()) as { error: string }).error
  return signIn(fields.email, fields.password)
}

export async function serverVersion(): Promise<string> {
  const res = await api().api.version.$get()
  return (await res.json()).version
}
