import { lookup as dnsLookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { SafeError } from '../safe-error.ts'

// Where a model request may go (ASK-21, ADR 0006): enforced on the request itself, not on a provider's name.

export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
/** Every address a host name resolves to. */
export type Lookup = (host: string) => Promise<string[]>

export const systemLookup: Lookup = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address)

/** A model request went, or would have gone, somewhere it may not. */
export class Refused extends SafeError {}
/** A refusal that surely cost nothing: the request never went, or the answer was no model's reply (review finding 4). */
export class Unbilled extends Refused {}

/** The most of a reply read from a provider: a model's answer here is a few hundred bytes (review finding 9). */
export const MAX_REPLY_BYTES = 256 * 1024

// Loopback, the private ranges, link-local, and 100.64/10, which Tailscale gives the family's own machines.
const LOCAL = new BlockList()
for (const [network, prefix] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10]] as const) LOCAL.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) LOCAL.addSubnet(network, prefix, 'ipv6')

/** On this machine or the family's own network. An IPv4 address written as IPv6 (`::ffff:10.0.0.5`) is judged as IPv4. */
export function isLocalAddress(address: string) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1]
  const plain = mapped ?? address
  const family = isIP(plain)
  return family !== 0 && LOCAL.check(plain, family === 4 ? 'ipv4' : 'ipv6')
}

const urlOf = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : String(input))
const redirected = (res: Response) => res.status >= 300 && res.status < 400

/** The reply, read whole up to `MAX_REPLY_BYTES`; a longer one is refused before any of it is parsed. */
async function capped(res: Response): Promise<Response> {
  const reader = res.body?.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.byteLength
    if (size > MAX_REPLY_BYTES) {
      await reader?.cancel()
      throw new Refused('A model reply was too long.')
    }
    chunks.push(part.value)
  }
  return new Response(Buffer.concat(chunks), { status: res.status, statusText: res.statusText, headers: res.headers })
}

/** A cloud provider's transport: its one API origin, never redirected away, so its key is sent nowhere else. */
export const pinned =
  (origin: string, fetch: Fetch): Fetch =>
  async (input, init) => {
    if (urlOf(input).origin !== origin) throw new Unbilled(`A request for ${origin} was addressed elsewhere.`)
    const res = await fetch(input, { ...init, redirect: 'manual' })
    if (redirected(res)) throw new Unbilled(`${origin} answered with a redirect, which is not followed.`)
    return capped(res)
  }

/**
 * A local model's transport: only to a host that resolves wholly to loopback or private-network addresses, checked before
 * every request and every redirect; a redirect to another host is refused.
 * shortcut: the name is resolved again by the request itself, so a DNS server that answers differently the second time
 * (rebinding) could still redirect it; pin the checked address in the connection if OLLAMA_URL ever names an untrusted host.
 */
export const localOnly =
  (fetch: Fetch, lookup: Lookup = systemLookup): Fetch =>
  async (input, init) => {
    let url = urlOf(input)
    const host = url.host
    for (let hops = 0; hops < 5; hops++) {
      const name = url.hostname.replace(/^\[|\]$/g, '')
      const addresses = isIP(name) ? [name] : await lookup(name).catch(() => [])
      if (!addresses.length || !addresses.every(isLocalAddress)) throw new Unbilled('A local model may be reached only on this machine or the home network.')
      const res = await fetch(url.href, { ...init, redirect: 'manual' })
      const location = res.headers.get('location')
      if (!redirected(res) || !location) return capped(res)
      const next = new URL(location, url)
      if (next.host !== host) throw new Refused('A local model redirected to another host, which is not followed.')
      url = next
    }
    throw new Refused('A local model redirected too many times.')
  }
