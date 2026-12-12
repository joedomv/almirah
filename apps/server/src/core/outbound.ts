import { SafeError } from './safe-error.ts'

// The server's own requests for public data, such as the daily market files (HLD-11). What comes back is untrusted:
// bounded in size and time, and never followed to another host.

/** A request that was, or would have been, outside the limits. */
export class OutboundRefused extends SafeError {}

export interface Reply {
  status: number
  body: Buffer
  /** The reply's headers; a stand-in for a public file may leave them out. */
  headers?: Headers
}
export interface OutboundInit {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  /** Ends the request early when it aborts, as well as at the deadline. */
  signal?: AbortSignal
}
/** One request for a public file: https only, a same-host redirect at most a few times, the reply read whole within its limits. */
export type Outbound = (url: string, init?: OutboundInit) => Promise<Reply>

/** The largest public file read: AMFI's NAV file is about 1.5 MB, BSE's day about 0.9 MB. */
export const OUTBOUND_BYTES = 8 * 1024 * 1024
export const OUTBOUND_MS = 60_000
const REDIRECTS = 3

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export function outbound(fetch: Fetch, { maxBytes = OUTBOUND_BYTES, timeoutMs = OUTBOUND_MS } = {}): Outbound {
  return async (address, init = {}) => {
    const signal = init.signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), init.signal]) : AbortSignal.timeout(timeoutMs)
    let url = new URL(address)
    if (url.protocol !== 'https:') throw new OutboundRefused('Public data is asked for over https only.')
    for (let hop = 0; ; hop++) {
      // A generic name, as the release check sends: no version and no install id.
      const res = await fetch(url, { method: init.method ?? 'GET', headers: { ...init.headers, 'user-agent': 'almirah-server' }, body: init.body, redirect: 'manual', signal })
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel()
        const next = new URL(res.headers.get('location') ?? '', url)
        if (next.host !== url.host || next.protocol !== 'https:') throw new OutboundRefused(`${url.host} redirected to another host, which is not followed.`)
        if (hop >= REDIRECTS) throw new OutboundRefused(`${url.host} redirected too many times.`)
        url = next
        continue
      }
      return { status: res.status, headers: res.headers, body: await readUpTo(res, maxBytes, url.host, signal) }
    }
  }
}

async function readUpTo(res: Response, maxBytes: number, host: string, signal: AbortSignal): Promise<Buffer> {
  const reader = res.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  // The deadline holds for the whole reply, whatever the transport does with the signal.
  const stop = () => {
    reader.cancel().catch(() => undefined)
  }
  if (signal.aborted) stop()
  signal.addEventListener('abort', stop, { once: true })
  const chunks: Uint8Array[] = []
  for (let size = 0; ; ) {
    const { done, value } = await reader.read()
    if (done) {
      if (signal.aborted) throw new OutboundRefused(`${host} took too long to answer.`)
      return Buffer.concat(chunks)
    }
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw new OutboundRefused(`${host} answered more than ${maxBytes} bytes.`)
    }
    chunks.push(value)
  }
}
