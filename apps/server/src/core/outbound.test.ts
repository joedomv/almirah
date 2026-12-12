import { expect, test } from 'vitest'
import { outbound, OutboundRefused } from './outbound.ts'

/** A made-up server: each URL's answer, and every request it saw. */
function server(answers: Record<string, () => Response>) {
  const seen: { url: string; init: RequestInit | undefined }[] = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    seen.push({ url, init })
    const answer = answers[url]
    if (!answer) throw new Error(`no made-up answer for ${url}`)
    return answer()
  }
  return { fetch, seen }
}

test('a public file is read whole, asked for as the server and no one in particular', async () => {
  const s = server({ 'https://example.test/file.txt': () => new Response('made-up file') })
  const reply = await outbound(s.fetch)('https://example.test/file.txt')
  expect(reply).toMatchObject({ status: 200, body: Buffer.from('made-up file') })
  expect(new Headers(s.seen[0]!.init?.headers).get('user-agent')).toBe('almirah-server')
  expect(s.seen[0]!.init?.redirect).toBe('manual')
})

test('a reply longer than its limit is refused, and read no further', async () => {
  let pulled = 0
  const endless = () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          pulled++
          controller.enqueue(new Uint8Array(1024))
        },
      }),
    )
  const s = server({ 'https://example.test/big': endless })
  await expect(outbound(s.fetch, { maxBytes: 10 * 1024 })('https://example.test/big')).rejects.toBeInstanceOf(OutboundRefused)
  expect(pulled).toBeLessThan(20)
})

test('a redirect is followed on the same host only', async () => {
  const s = server({
    'https://example.test/old': () => new Response(null, { status: 302, headers: { location: '/new' } }),
    'https://example.test/new': () => new Response('moved here'),
    'https://example.test/away': () => new Response(null, { status: 301, headers: { location: 'https://elsewhere.test/file' } }),
    'https://example.test/loop': () => new Response(null, { status: 302, headers: { location: '/loop' } }),
  })
  const get = outbound(s.fetch)
  expect((await get('https://example.test/old')).body.toString()).toBe('moved here')
  await expect(get('https://example.test/away')).rejects.toBeInstanceOf(OutboundRefused)
  expect(s.seen.map((request) => request.url)).not.toContain('https://elsewhere.test/file')
  await expect(get('https://example.test/loop')).rejects.toBeInstanceOf(OutboundRefused)
})

test('a server that never finishes its reply is given up on in time', async () => {
  const stalled = () => new Response(new ReadableStream({ start: (controller) => controller.enqueue(new Uint8Array(5)) }))
  const s = server({ 'https://example.test/slow': stalled })
  const started = Date.now()
  await expect(outbound(s.fetch, { timeoutMs: 100 })('https://example.test/slow')).rejects.toThrow()
  expect(Date.now() - started).toBeLessThan(2_000)
})

test('only https is asked', async () => {
  const s = server({})
  await expect(outbound(s.fetch)('http://example.test/file')).rejects.toBeInstanceOf(OutboundRefused)
  expect(s.seen).toEqual([])
})
