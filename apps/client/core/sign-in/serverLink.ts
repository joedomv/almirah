export interface ServerLink {
  /** The server's origin, such as `https://almirah.example.ts.net`. */
  server: string
  /** Present when the link came from a setup QR code: its pairing token (HH-3). */
  pairingToken?: string
  /** Present when the link came from an invite (HH-14). */
  inviteToken?: string
  publicKey?: string
}

/**
 * Reads what a Member typed or scanned to tell the app its server (APP-2).
 * Returns null unless it is an HTTPS address, or localhost during development (APP-4).
 */
export function parseServerLink(input: string): ServerLink | null {
  const text = input.trim()
  let url: URL
  try {
    url = new URL(text.includes('://') ? text : `https://${text}`)
  } catch {
    return null
  }
  const isLocalhost = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalhost)) return null
  const token = url.searchParams.get('token') ?? undefined
  return {
    server: url.origin,
    ...(url.pathname === '/invite' ? { inviteToken: token } : { pairingToken: token }),
    publicKey: url.searchParams.get('key') ?? undefined,
  }
}
