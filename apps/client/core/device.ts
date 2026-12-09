import { createAuthClient } from 'better-auth/react'
import type { ServerLink } from './sign-in/serverLink'

// What differs by device. This is the web: `device.native.ts` is the iOS app.
// The web app is served by its server, and its session is the server's HTTP-only cookie (HH-9).

export const signIn = (server: string) => createAuthClient({ baseURL: server }).signIn

export const savedServer = async (): Promise<string | null> => window.location.origin

export const saveServer = (_link: ServerLink): void => {}

/** What a request to the server needs to carry the session. The browser sends the cookie by itself. */
export const session = async (_server: string): Promise<{ headers: Record<string, string>; credentials?: RequestCredentials }> => ({ headers: {} })
