import { passkeyClient } from '@better-auth/passkey/client'
import { twoFactorClient } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'
import type { ServerLink } from './sign-in/serverLink'

// What differs by device. This is the web: `device.native.ts` is the iOS app.
// The web app is served by its server, and its session is the server's HTTP-only cookie (HH-9).

export const auth = (server: string) => createAuthClient({ baseURL: server, plugins: [twoFactorClient(), passkeyClient()] })

/** Browsers offer passkeys only on a page served over HTTPS (ADR 0004). */
export const passkeysWork: boolean = typeof PublicKeyCredential !== 'undefined'

export const savedServer = async (): Promise<string | null> => window.location.origin

export const saveServer = async (_link: ServerLink): Promise<void> => {}

/** False: the web app always talks to the server that served it. */
export const changesServer: boolean = false

/** What a request to the server needs to carry the session. The browser sends the cookie by itself. */
export const session = async (_server: string): Promise<{ headers: Record<string, string>; credentials?: RequestCredentials }> => ({ headers: {} })

/** The invite token, when the browser opened an invite link (HH-14). */
export const openedInvite = (): string | null =>
  window.location.pathname === '/invite' ? new URLSearchParams(window.location.search).get('token') : null

/** After joining: drops the invite from the address bar, so the app opens at Home and a reload does not offer it again. */
export const leaveInvite = (): void => window.history.replaceState(null, '', '/')

/** Saves a file the Member keeps, such as the archive of their Private records (HH-28): a download. True when saved. */
export const saveFile = async (name: string, text: string): Promise<boolean> => {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  link.download = name
  link.click()
  URL.revokeObjectURL(link.href)
  // shortcut: a browser does not say whether the download was kept; the iOS app does (device.native.ts).
  return true
}
