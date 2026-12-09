import type { AppType } from '@almirah/server'
import { hc } from 'hono/client'
import { leaveInvite, openedInvite, savedServer, saveServer, session, signIn as deviceSignIn } from './device'
import type { InviteFields } from './sign-in/AcceptInvite'
import type { ServerLink } from './sign-in/serverLink'
import type { SetupFields } from './sign-in/Setup'

// The one place the client reaches the server (APP-3). Types come from the server's routes.
let server = ''

export const api = () =>
  hc<AppType>(server || '/', {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const { headers, credentials } = await session(server)
      // Hono hands over a Headers object, which a spread would empty: the content type would be lost.
      const merged = new Headers(init?.headers)
      for (const [name, value] of Object.entries(headers)) merged.set(name, value)
      return fetch(input, { ...init, credentials, headers: merged })
    },
  })

/** True when the app knows its server. */
export async function loadServer(): Promise<boolean> {
  server ||= (await savedServer()) ?? ''
  return server !== ''
}

export function useServer(link: ServerLink): void {
  server = link.server
  saveServer(link)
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
  const { error } = await deviceSignIn(server).email({ email, password })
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

/** The address this device reaches its server on, which an invite carries to the next device (HH-14). */
export const serverAddress = (): string => server || window.location.origin

/** Accepts an invite (HH-15): makes this person a Member, then signs in. */
export async function acceptInvite(token: string, fields: InviteFields): Promise<string | null> {
  const res = await api().api.invites.accept.$post({ json: { token, ...fields } })
  if (!res.ok) return ((await res.json()) as { error: string }).error
  return signIn(fields.email, fields.password)
}

export { leaveInvite, openedInvite }
