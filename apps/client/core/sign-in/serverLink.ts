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
  // A setup QR code keeps its pairing token in the fragment (HH-3); an invite link in the query (HH-14).
  const fragment = new URLSearchParams(url.hash.slice(1))
  const param = (name: string) => url.searchParams.get(name) ?? fragment.get(name) ?? undefined
  const token = param('token')
  return {
    server: url.origin,
    ...(url.pathname === '/invite' ? { inviteToken: token } : { pairingToken: token }),
    publicKey: param('key'),
  }
}
