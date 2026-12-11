import { sql } from 'kysely'
import { expect, test } from 'vitest'
import { SETUP_PASSWORD, startFresh } from '../test-support.ts'
import { trustedProxies } from './proxy.ts'

const PROXY = '172.18.0.1' // a Docker network's gateway, where a proxy on the same host connects from
const OUTSIDER = '203.0.113.7'
const CLIENT = '198.51.100.9'
const forwarded = { 'x-forwarded-for': CLIENT, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'almirah.example.test' }
const from = (remoteAddress: string) => ({ incoming: { socket: { remoteAddress } } })

/** A set-up server reached at http://10.0.0.5:8080; returns what a request from `peer` with `headers` sees. */
async function seenFrom(trustedProxy: string | undefined, peer: string, headers: Record<string, string>) {
  const s = await startFresh({ trustedProxy })
  const unlocked = await (await s.app.request('http://10.0.0.5:8080/setup', { method: 'POST', body: new URLSearchParams({ setupPassword: SETUP_PASSWORD }) })).text()
  const token = /name="token" value="([0-9a-f]{32})"/.exec(unlocked)![1]!
  const fields = { token, almirahName: 'The Example Family', name: 'Asha Example', email: 'asha@example.test', password: 'made-up horse battery' }
  await s.app.request('http://10.0.0.5:8080/setup', { method: 'POST', body: new URLSearchParams(fields) })

  // A sign-in, whose session records the client's address; its Origin is the origin the server should believe.
  const believed = headers['x-forwarded-proto'] && peer === PROXY && trustedProxy ? 'https://almirah.example.test' : 'http://10.0.0.5:8080'
  const signIn = await s.app.request(
    'http://10.0.0.5:8080/api/auth/sign-in/email',
    { method: 'POST', headers: { ...headers, 'content-type': 'application/json', origin: believed }, body: JSON.stringify({ email: fields.email, password: fields.password }) },
    from(peer),
  )
  expect(signIn.status).toBe(200)
  const cookie = signIn.headers.get('set-cookie')!.split(';')[0]!
  const [session] = (await sql<{ ipAddress: string }>`select "ipAddress" from session order by "createdAt" desc limit 1`.execute(s.db)).rows

  // A reset link, built from the request's own address when PUBLIC_URL is not set.
  const reset = await s.app.request(
    'http://10.0.0.5:8080/api/reset-links',
    { method: 'POST', headers: { ...headers, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ email: fields.email }) },
    from(peer),
  )
  const { link }: { link: string } = await reset.json()
  return { address: session?.ipAddress, origin: new URL(link).origin }
}

test('without TRUSTED_PROXY, forwarded headers are ignored: the address is the socket peer and links use the request (OPS-7)', async () => {
  expect(await seenFrom(undefined, PROXY, forwarded)).toEqual({ address: PROXY, origin: 'http://10.0.0.5:8080' })
})

test('with TRUSTED_PROXY, a request from that proxy is taken at its word: client address, scheme and host (OPS-7)', async () => {
  expect(await seenFrom('172.16.0.0/12', PROXY, forwarded)).toEqual({ address: CLIENT, origin: 'https://almirah.example.test' })
})

test('with TRUSTED_PROXY, the same headers from anyone else are ignored (OPS-7)', async () => {
  expect(await seenFrom('172.16.0.0/12', OUTSIDER, forwarded)).toEqual({ address: OUTSIDER, origin: 'http://10.0.0.5:8080' })
})

test('a client cannot choose its address by sending its own X-Forwarded-For through the proxy, or the header sign-in reads (OPS-7)', async () => {
  const spoofed = { ...forwarded, 'x-forwarded-for': `192.0.2.66, ${CLIENT}`, 'x-almirah-client': '192.0.2.77' }
  expect((await seenFrom('172.16.0.0/12', `::ffff:${PROXY}`, spoofed)).address).toBe(CLIENT)
  expect((await seenFrom(undefined, OUTSIDER, spoofed)).address).toBe(OUTSIDER)
})

test('TRUSTED_PROXY takes addresses and ranges, and refuses to start on anything else (OPS-7)', () => {
  expect(trustedProxies(undefined)).toBeUndefined()
  expect(trustedProxies(' ')).toBeUndefined()
  const list = trustedProxies('172.16.0.0/12, 10.0.0.2, fd00::/8')!
  expect(list.check('172.31.255.1', 'ipv4')).toBe(true)
  expect(list.check('10.0.0.2', 'ipv4')).toBe(true)
  expect(list.check('10.0.0.3', 'ipv4')).toBe(false)
  expect(list.check('fd12::1', 'ipv6')).toBe(true)
  for (const bad of ['on', 'proxy.example.test', '10.0.0.0/33', '10.0.0.0/8/1', '10.0.0.0/x']) {
    expect(() => trustedProxies(bad)).toThrow('TRUSTED_PROXY must list IP addresses or ranges')
  }
})
