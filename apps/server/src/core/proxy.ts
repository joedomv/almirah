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
 * X-Forwarded-For and, when PUBLIC_URL is not set, the request's origin from X-Forwarded-Proto and X-Forwarded-Host;
 * from anyone else those headers are dropped, and the client is the socket's peer. Either way the address is put in
 * `CLIENT_ADDRESS`. With PUBLIC_URL set, it is the request's origin, whatever any header says (OPS-6).
 */
export function proxyHeaders(trusted: BlockList | undefined, publicUrl: string | undefined) {
  const isTrusted = (address: string) => trusted !== undefined && isIP(address) !== 0 && trusted.check(address, family(address))
  return createMiddleware(async (c, next) => {
    // Node's socket, as @hono/node-server passes it; absent when a test calls the app with no connection.
    const socketAddress: unknown = c.env?.incoming?.socket?.remoteAddress
    const peer = typeof socketAddress === 'string' ? plain(socketAddress) : undefined
    const headers = new Headers(c.req.raw.headers)
    const { pathname, search, host } = new URL(c.req.url)
    let client = peer
    let origin = publicUrl
    if (peer !== undefined && isTrusted(peer)) {
      client = forwardedClient(headers.get('x-forwarded-for'), isTrusted) ?? peer
      origin ??= forwardedOrigin(headers.get('x-forwarded-proto'), headers.get('x-forwarded-host') ?? host)
    }
    for (const name of FORWARDED) headers.delete(name)
    if (client !== undefined) headers.set(CLIENT_ADDRESS, client)
    const raw = c.req.raw
    // Node needs `duplex` to send a body it reads as a stream; the DOM's RequestInit type does not list it.
    const init: RequestInit & { duplex: 'half' } = { method: raw.method, headers, body: raw.body, signal: raw.signal, duplex: 'half' }
    c.req.raw = new Request(origin ? origin + pathname + search : c.req.url, init)
    await next()
  })
}

/**
 * The client, read from the right: each proxy appends the address it was reached from, so the first hop that is not
 * a trusted proxy is the client. Undefined when every hop is trusted, or one cannot be read: nothing left of it is believed.
 */
function forwardedClient(header: string | null, isTrusted: (address: string) => boolean): string | undefined {
  for (const hop of (header ?? '').split(',').map((entry) => plain(entry.trim())).reverse()) {
    if (isIP(hop) === 0) return undefined
    if (!isTrusted(hop)) return hop
  }
  return undefined
}

/** The origin a trusted proxy says it was reached on; only from single values, which the proxy must set itself, not pass on. */
function forwardedOrigin(proto: string | null, host: string): string | undefined {
  if ((proto !== 'http' && proto !== 'https') || host.includes(',')) return undefined
  const origin = URL.parse(`${proto}://${host}`)
  return origin && origin.pathname === '/' && !origin.search && !origin.hash && !origin.username && !origin.password ? origin.origin : undefined
}
