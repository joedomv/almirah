import { createHmac } from 'node:crypto'
import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'

const password = 'made-up horse battery'
const json = { 'content-type': 'application/json' }
const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** The six-digit code an authenticator app shows (RFC 6238), worked out here so the test does not lean on the server's own maths. */
function totpCode(uri: string, at = Date.now()): string {
  const bits = [...new URL(uri).searchParams.get('secret')!].map((c) => base32.indexOf(c).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)))
  const mac = createHmac('sha1', key).update(counter).digest()
  const offset = mac[19]! & 15
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

const cookies = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')

test('a Member adds TOTP; signing in then takes the password and a code (HH-8)', async () => {
  const s = await startSignedIn()
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    s.app.request(`/api/auth${path}`, { method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify(body) })
  const cookie = (s.signedIn().headers as Record<string, string>).cookie!

  const enabled = await post('/two-factor/enable', { password }, { cookie })
  expect(enabled.status).toBe(200)
  const { totpURI, backupCodes } = (await enabled.json()) as { totpURI: string; backupCodes: string[] }
  expect(totpURI).toMatch(/^otpauth:\/\/totp\/Almirah/)
  expect(backupCodes.length).toBeGreaterThan(0)
  // Not on until the Member proves their app shows the right code.
  expect(((await (await s.app.request('/api/me', s.signedIn())).json()) as { member: { totp: boolean } }).member.totp).toBe(false)
  expect((await post('/two-factor/verify-totp', { code: totpCode(totpURI) }, { cookie })).status).toBe(200)

  // A new device: the password alone no longer gives a session.
  const first = await post('/sign-in/email', { email: 'asha@example.test', password })
  expect(first.status).toBe(200)
  expect(await first.json()).toMatchObject({ twoFactorRedirect: true })
  expect((await s.app.request('/api/me', { headers: { cookie: cookies(first) } })).status).toBe(401)

  expect((await post('/two-factor/verify-totp', { code: '000000' === totpCode(totpURI) ? '111111' : '000000' }, { cookie: cookies(first) })).status).toBe(401)
  const second = await post('/two-factor/verify-totp', { code: totpCode(totpURI) }, { cookie: cookies(first) })
  expect(second.status).toBe(200)
  const me = await s.app.request('/api/me', { headers: { cookie: cookies(second) } })
  expect(((await me.json()) as { member: { totp: boolean } }).member.totp).toBe(true)

  // The stored secret is not the one in the authenticator app (OPS-10).
  const row = await s.db.selectFrom('totp').select('secret').executeTakeFirstOrThrow()
  expect(row.secret).not.toContain(new URL(totpURI).searchParams.get('secret')!)
})

test('a Member can start adding a passkey for the address they reached the server by, and the password still works (HH-8)', async () => {
  const s = await startSignedIn()
  const res = await s.app.request('https://almirah.example.test/api/auth/passkey/generate-register-options', s.signedIn())
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ rp: { name: 'Almirah', id: 'almirah.example.test' }, user: { name: 'asha@example.test' } })
  expect((await s.app.request('/api/auth/passkey/generate-register-options')).status).toBe(401)

  const signIn = await s.app.request('/api/auth/sign-in/email', { method: 'POST', headers: json, body: JSON.stringify({ email: 'asha@example.test', password }) })
  expect(signIn.status).toBe(200)
})

test('once TOTP is set up, its secret cannot be read back, even with the password (HH-8)', async () => {
  const s = await startSignedIn()
  let cookie = (s.signedIn().headers as Record<string, string>).cookie!
  const post = async (path: string, body: unknown) => {
    const res = await s.app.request(`/api/auth${path}`, { method: 'POST', headers: { ...json, cookie }, body: JSON.stringify(body) })
    cookie = cookies(res) || cookie // turning TOTP on renews the session
    return res
  }
  const { totpURI } = (await (await post('/two-factor/enable', { password })).json()) as { totpURI: string }
  expect((await post('/two-factor/verify-totp', { code: totpCode(totpURI) })).status).toBe(200)
  expect((await s.app.request('/api/me', { headers: { cookie } })).status).toBe(200)

  const readBack = await post('/two-factor/get-totp-uri', { password })
  expect(readBack.status).toBe(404)
  expect(await readBack.text()).not.toContain(new URL(totpURI).searchParams.get('secret')!)
})
