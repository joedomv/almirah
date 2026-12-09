import type { AppType } from '@almirah/server'
import { hc } from 'hono/client'

// The one place the client reaches the server (ADR 0010). Types come from the server's routes.
// shortcut: same-origin only, which is all the web build needs; the iOS app needs a server URL.
export const api = hc<AppType>('/')
