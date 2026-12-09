import { createHmac } from 'node:crypto'
import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'
import { createAuth } from '../people/auth.ts'
import { ALMIRAH } from './secrets.ts'

// OPS-11 for better-auth's own endpoints (/api/auth/*). The first Member, with TOTP on, sends each one a request that does
// its job, in this order. No answer may hold a stored secret, or the TOTP secret once it has been shown at enable.
// An endpoint better-auth adds in an upgrade fails the first test until it is given a line here.
// Endpoints the app does not use answer 404: `signInEndpoints` in core/people/roles.ts lists the ones it does (HH-32).

const password = 'made-up horse battery'
const newPassword = 'made-up staple correct'
const provider = 'made-up-' + 'provider-key-' + 'for-tests'
const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function totpCode(secret: string, at = Date.now()): string {
  const bits = [...secret].map((c) => base32.indexOf(c).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)))
  const mac = createHmac('sha1', key).update(counter).digest()
  const offset = mac[19]! & 15
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

interface Known {
  totpSecret: string
  backupCode: string
  sessionToken: string
}
type Send = { method: 'GET' | 'POST'; path?: string; body?: (k: Known) => unknown; status: number; otherDevice?: true }

const notSent = {
  social: 'no social sign-in is configured',
  email: 'the Almirah never sends mail (HH-7), so nothing can carry the link or code',
  passkey: 'needs a real authenticator\'s signature; covered by devices.test.ts as far as it can be',
}

const requests: Record<string, Send | string> = {
  '/ok': { method: 'GET', status: 404 },
  '/error': { method: 'GET', status: 404 },
  '/get-session': { method: 'GET', status: 200 },
  '/verify-password': { method: 'POST', body: () => ({ password }), status: 404 },
  '/update-user': { method: 'POST', body: () => ({ name: 'Asha Example' }), status: 404 },
  '/update-session': { method: 'POST', body: () => ({}), status: 404 }, // sessions have no fields a Member may change
  '/list-sessions': { method: 'GET', status: 404 },
  '/list-accounts': { method: 'GET', status: 404 },
  '/two-factor/enable': { method: 'POST', body: () => ({ password }), status: 200 },
  '/two-factor/verify-totp': { method: 'POST', body: (k) => ({ code: totpCode(k.totpSecret) }), status: 200 },
  '/two-factor/get-totp-uri': { method: 'POST', body: () => ({ password }), status: 404 }, // turned off (HH-8)
  '/two-factor/generate-backup-codes': { method: 'POST', body: () => ({ password }), status: 200 },
  '/two-factor/verify-backup-code': { method: 'POST', body: (k) => ({ code: k.backupCode }), status: 200 },
  '/passkey/generate-register-options': { method: 'GET', status: 200 },
  '/passkey/generate-authenticate-options': { method: 'GET', status: 200 },
  '/passkey/list-user-passkeys': { method: 'GET', status: 200 },
  '/passkey/update-passkey': { method: 'POST', body: () => ({ id: 'made-up-passkey', name: 'Made-up key' }), status: 404 },
  '/passkey/delete-passkey': { method: 'POST', body: () => ({ id: 'made-up-passkey' }), status: 404 },
  '/change-password': { method: 'POST', body: () => ({ currentPassword: password, newPassword }), status: 200 },
  '/sign-up/email': { method: 'POST', body: () => ({ name: 'Made-up Stranger', email: 'stranger@example.test', password: newPassword }), status: 404 },
  '/reset-password': { method: 'POST', body: () => ({ token: 'made-up-token', newPassword }), status: 404 },
  '/reset-password/:token': { method: 'GET', path: '/reset-password/made-up-token?callbackURL=/', status: 404 },
  '/request-password-reset': notSent.email,
  '/verify-email': notSent.email,
  '/send-verification-email': notSent.email,
  '/change-email': notSent.email,
  '/two-factor/send-otp': notSent.email,
  '/two-factor/verify-otp': notSent.email,
  '/delete-user': { method: 'POST', body: () => ({ password: newPassword }), status: 404 },
  '/delete-user/callback': { method: 'GET', path: '/delete-user/callback?token=made-up-token', status: 404 },
  '/sign-in/social': notSent.social,
  '/callback/:id': notSent.social,
  '/link-social': notSent.social,
  '/unlink-account': notSent.social,
  '/refresh-token': notSent.social,
  '/get-access-token': notSent.social,
  '/account-info': notSent.social,
  '/expo-authorization-proxy': notSent.social,
  '/passkey/verify-registration': notSent.passkey,
  '/passkey/verify-authentication': notSent.passkey,
  '/two-factor/disable': { method: 'POST', body: () => ({ password: newPassword }), status: 200 },
  // A second device signs in: its session is the one /revoke-session ends.
  '/sign-in/email': { method: 'POST', body: () => ({ email: 'asha@example.test', password: newPassword }), status: 200, otherDevice: true },
  '/revoke-session': { method: 'POST', body: (k) => ({ token: k.sessionToken }), status: 404 },
  '/revoke-other-sessions': { method: 'POST', body: () => ({}), status: 404 },
  '/revoke-sessions': { method: 'POST', body: () => ({}), status: 404 },
  '/sign-out': { method: 'POST', body: () => ({}), status: 200 },
}

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]!)

test('every better-auth endpoint is sent by this file, or left out with a reason', async () => {
  const s = await startSignedIn()
  const auth = await createAuth(s.db, s.secrets)
  const reachable = Object.values(auth.api).flatMap((endpoint) => ('path' in endpoint && endpoint.path ? [endpoint.path] : []))
  expect(reachable.filter((path) => !(path in requests))).toEqual([])
})

test('no better-auth endpoint returns a secret, the TOTP secret included once it has been shown (OPS-11, HH-8)', async () => {
  const s = await startSignedIn()
  await s.secrets.set('anthropic-api-key', ALMIRAH, provider)
  const secrets = [provider, (await s.secrets.get('auth-secret', ALMIRAH))!, (await s.secrets.get('server-private-key', ALMIRAH))!]
  const jar = new Map<string, string>()
  const keep = (res: Response) => cookiesOf(res).forEach((c) => jar.set(c.split('=')[0]!, c))
  keep(new Response(null, { headers: { 'set-cookie': s.signedIn().headers.cookie! } }))
  const known: Known = { totpSecret: '', backupCode: '', sessionToken: '' }
  const answers: string[] = []

  for (const [path, send] of Object.entries(requests)) {
    if (typeof send === 'string') continue
    const res = await s.app.request(`http://almirah.example.test/api/auth${send.path ?? path}`, {
      method: send.method,
      headers: { 'content-type': 'application/json', origin: 'http://almirah.example.test', cookie: [...jar.values()].join('; ') },
      ...(send.body && { body: JSON.stringify(send.body(known)) }),
    })
    const text = await res.text()
    expect(res.status, `${path}: ${text.slice(0, 200)}`).toBe(send.status)
    if (!send.otherDevice) keep(res)
    let checked = text
    if (path === '/two-factor/enable') {
      // The one answer that may show the TOTP secret, in its totpURI field and nowhere else (HH-8).
      const { totpURI, ...rest }: { totpURI: string } = JSON.parse(text)
      known.totpSecret = new URL(totpURI).searchParams.get('secret')!
      checked = JSON.stringify(rest)
    }
    if (path === '/two-factor/generate-backup-codes') {
      const { backupCodes }: { backupCodes: string[] } = JSON.parse(text)
      known.backupCode = backupCodes[0]!
    }
    if (send.otherDevice) {
      known.sessionToken = (await s.db.selectFrom('session').select('token').orderBy('createdAt', 'desc').executeTakeFirstOrThrow()).token
    }
    answers.push(checked, JSON.stringify([...res.headers]))
  }

  expect(answers.length).toBeGreaterThan(40)
  const all = answers.join('\n')
  for (const secret of [...secrets, known.totpSecret]) expect(all).not.toContain(secret)
})
