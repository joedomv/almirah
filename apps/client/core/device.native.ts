import { expoClient } from '@better-auth/expo/client'
import { twoFactorClient } from 'better-auth/client/plugins'
import { createAuthClient } from 'better-auth/react'
import * as SecureStore from 'expo-secure-store'
import type { ServerLink } from './sign-in/serverLink'

// The iOS app: it is told its server (APP-2) and keeps its session in the Keychain (HH-9).
const SERVER_KEY = 'almirah.server'

export const auth = (server: string) =>
  createAuthClient({ baseURL: server, plugins: [expoClient({ scheme: 'almirah', storagePrefix: 'almirah', storage: SecureStore }), twoFactorClient()] })

// shortcut: no passkeys in the iOS app. They need an associated domain Apple can reach, which a tailnet-only
// address is not (ADR 0004), and a native WebAuthn module. Add both when a public domain is supported.
export const passkeysWork: boolean = false

export const savedServer = async (): Promise<string | null> => {
  const saved = await SecureStore.getItemAsync(SERVER_KEY)
  return saved ? (JSON.parse(saved) as ServerLink).server : null
}

// The public key is kept with the address, for checking the server later.
export const saveServer = (link: ServerLink): void =>
  void SecureStore.setItemAsync(SERVER_KEY, JSON.stringify({ server: link.server, publicKey: link.publicKey }))

// 'omit' keeps the system's own cookie store out of it, so the Keychain copy is the only one.
export const session = async (server: string): Promise<{ headers: Record<string, string>; credentials?: RequestCredentials }> => ({
  headers: { cookie: await auth(server).getCookie() },
  credentials: 'omit',
})

// shortcut: the iOS app takes an invite by scanning its QR code in the app; opening the link from outside
// lands in Safari and the web app. Universal links would bring it here instead.
export const openedInvite = (): string | null => null

export const leaveInvite = (): void => {}
