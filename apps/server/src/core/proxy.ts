import { createMiddleware } from 'hono/factory'
import { BlockList, isIP } from 'node:net'

/** The header the server sets to the client's address, after removing any a client sent. Sign-in reads only this one (OPS-7). */
export const CLIENT_ADDRESS = 'x-almirah-client'
const FORWARDED = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', CLIENT_ADDRESS]

/** `::ffff:172.18.0.1`, as a dual-stack socket reports an IPv4 peer, is `172.18.0.1`. */
const plain = (address: string) => (address.startsWith('::ffff:') && isIP(address.slice(7)) === 4 ? address.slice(7) : address)
const family = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4')

/** TRUSTED_PROXY from `.env`: addresses or ranges, comma-separated, such as `172.16.0.0/12`. Empty: no proxy is trusted. */
export function trustedProxies(value: string | undefined): BlockList | undefined {
  const entries = (value ?? '').split(',').map((entry) => entry.trim()).filter(Boolean)
  if (entries.length === 0) return undefined
  const list = new BlockList()
  for (const entry of entries) {
    const [address = '', bits, extra] = entry.split('/')
    const maxBits = isIP(address) === 6 ? 128 : 32
    if (!isIP(address) || extra !== undefined || (bits !== undefined && !(/^\d+$/.test(bits) && Number(bits) <= maxBits))) {
      throw new Error(`TRUSTED_PROXY must list IP addresses or ranges, such as 172.16.0.0/12, not "${entry}".`)
    }
    if (bits === undefined) list.addAddress(address, family(address))
    else list.addSubnet(address, Number(bits), family(address))
  }
  return list
}

/**
 * OPS-7: what every later handler sees as the request. From a trusted proxy, the client's address comes from
 * X-Forwarded-For and the request's origin from X-Forwarded-Proto and X-Forwarded-Host; from anyone else those headers
 * are dropped, and the client is the socket's peer. Either way the address is put in `CLIENT_ADDRESS`.
 */
export function proxyHeaders(trusted: BlockList | undefined) {
  const isTrusted = (address: string) => trusted !== undefined && isIP(address) !== 0 && trusted.check(address, family(address))
  return createMiddleware(async (c, next) => {
    // Node's socket, as @hono/node-server passes it; absent when a test calls the app with no connection.
    const socketAddress: unknown = c.env?.incoming?.socket?.remoteAddress
    const peer = typeof socketAddress === 'string' ? plain(socketAddress) : undefined
    const headers = new Headers(c.req.raw.headers)
    let client = peer
    let url = c.req.url
    if (peer !== undefined && isTrusted(peer)) {
      // Read from the right: each proxy appends the address it was reached from, and only a trusted one's entry is believed.
      const hops = (headers.get('x-forwarded-for') ?? '').split(',').map((hop) => plain(hop.trim())).filter((hop) => isIP(hop) !== 0)
      client = hops.reverse().find((hop) => !isTrusted(hop)) ?? hops.at(-1) ?? peer
      const proto = headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
      const host = headers.get('x-forwarded-host')?.split(',')[0]?.trim()
      const origin = proto === 'http' || proto === 'https' ? URL.parse(`${proto}://${host ?? new URL(url).host}`) : null
      if (origin && origin.pathname === '/' && !origin.search && !origin.hash && !origin.username && !origin.password) {
        const { pathname, search } = new URL(url)
        url = origin.origin + pathname + search
      }
    }
    for (const name of FORWARDED) headers.delete(name)
    if (client !== undefined) headers.set(CLIENT_ADDRESS, client)
    const raw = c.req.raw
    // Node needs `duplex` to send a body it reads as a stream; the DOM's RequestInit type does not list it.
    const init: RequestInit & { duplex: 'half' } = { method: raw.method, headers, body: raw.body, signal: raw.signal, duplex: 'half' }
    c.req.raw = new Request(url, init)
    await next()
  })
}
