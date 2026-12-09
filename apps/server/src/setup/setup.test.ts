import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createApp } from '../app.ts'
import { openDatabase } from '../core/db/open.ts'
import { ALMIRAH, createSecrets } from '../core/secrets/secrets.ts'

const MINUTE = 60_000
// The master key lives outside the database, so a restart has the same one.
const masterKey = randomBytes(32)
const password = 'made-up horse battery'
const firstMember = { almirahName: 'The Example Family', name: 'Asha Example', email: 'asha@example.test', password }

/** A fresh server. `lines` is what it logged, `clock.now` is its time, `at(ip)` is a direct connection from that address. */
async function start(dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))) {
  const db = await openDatabase({ dataDir, version: '1.2.3' })
  const lines: string[] = []
  const clock = { now: Date.parse('2026-01-01T00:00:00Z') }
  const secrets = createSecrets({ db, masterKey })
  const app = await createApp({ db, secrets, log: (line) => lines.push(line), now: () => clock.now })
  const at = (remoteAddress: string) => ({ incoming: { socket: { remoteAddress } } })
  const token = () => /\b[0-9a-f]{32}\b/.exec(lines.join('\n'))?.[0]
  const setUp = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
    app.request('/setup', { method: 'POST', body: new URLSearchParams(fields), headers }, at('203.0.113.9'))
  return { app, db, secrets, dataDir, clock, at, token, setUp }
}

test('a fresh server logs a 128-bit setup token (HH-2)', async () => {
  const a = await start()
  const b = await start()
  expect(a.token()).toMatch(/^[0-9a-f]{32}$/)
  expect(b.token()).not.toBe(a.token())
})

test('a direct request from a local address gets the QR code, carrying the server URL, token and public key (HH-1, HH-3)', async () => {
  const s = await start()
  for (const address of ['127.0.0.1', '::1', '192.168.1.20', '10.0.0.7', '100.101.102.103', '::ffff:192.168.1.20']) {
    const res = await s.app.request('http://almirah.example.test:8080/setup', {}, s.at(address))
    expect(res.status).toBe(200)
    const page = await res.text()
    expect(page).toContain('<svg')
    const link = new URL(/href="([^"]+)"/.exec(page)![1]!.replaceAll('&amp;', '&'))
    expect(link.origin).toBe('http://almirah.example.test:8080')
    expect(link.searchParams.get('token')).toBe(s.token())
    expect(link.searchParams.get('key')).toMatch(/^[\w-]{40,}$/)
  }
})

test('a request with a proxy header, or from a public address, gets the code form and never the QR code or token (HH-3, acceptance 1)', async () => {
  const s = await start()
  const asked = [
    s.app.request('/setup', { headers: { 'X-Forwarded-For': '127.0.0.1' } }, s.at('127.0.0.1')),
    s.app.request('/setup', { headers: { Forwarded: 'for=127.0.0.1' } }, s.at('127.0.0.1')),
    s.app.request('/setup', { headers: { 'CF-Connecting-IP': '127.0.0.1' } }, s.at('127.0.0.1')),
    s.app.request('/setup', { headers: { 'Tailscale-Funnel-Request': '?1' } }, s.at('127.0.0.1')),
    s.app.request('/setup', {}, s.at('203.0.113.9')),
    s.app.request('/setup'), // no known address at all
  ]
  for (const res of await Promise.all(asked)) {
    expect(res.status).toBe(200)
    const page = await res.text()
    expect(page).not.toContain('<svg')
    expect(page).not.toContain(s.token())
    expect(page).toContain('name="token"')
  }
})

test('setup without the token, or with a wrong one, fails and creates nothing (HH-2, acceptance 2)', async () => {
  const s = await start()
  expect((await s.setUp(firstMember)).status).toBe(403)
  expect((await s.setUp({ ...firstMember, token: 'f'.repeat(32) })).status).toBe(403)
  expect((await s.app.request('/setup')).status).toBe(200) // still open
})

test('setup 31 minutes after start fails, and a restart reopens it (HH-4, acceptance 2)', async () => {
  const s = await start()
  s.clock.now += 31 * MINUTE
  expect((await s.setUp({ ...firstMember, token: s.token()! })).status).toBe(403)
  const page = await s.app.request('/setup', {}, s.at('127.0.0.1'))
  expect(page.status).toBe(403)
  expect(await page.text()).not.toContain(s.token())

  const restarted = await start(s.dataDir)
  expect((await restarted.setUp({ ...firstMember, token: s.token()! })).status).toBe(403) // the old token is dead
  expect((await restarted.setUp({ ...firstMember, token: restarted.token()! })).status).toBe(303)
})

test('setup creates the Almirah and the first Member, and signs this device in (HH-6, HH-9)', async () => {
  const s = await start()
  const res = await s.setUp({ ...firstMember, token: s.token()! })
  expect(res.status).toBe(303)
  expect(res.headers.get('location')).toBe('/')
  const cookie = res.headers.get('set-cookie')!
  expect(cookie).toMatch(/HttpOnly/i)

  const me = await s.app.request('/api/me', { headers: { cookie: cookie.split(';')[0]! } })
  expect(await me.json()).toEqual({
    member: { name: 'Asha Example', email: 'asha@example.test', role: 'full', personId: expect.any(String), totp: false },
    almirah: { name: 'The Example Family', homeCurrency: 'INR' },
  })
})

test('setup takes a Home currency, and refuses a password under 12 characters (HH-6, HH-7)', async () => {
  const s = await start()
  const short = await s.setUp({ ...firstMember, token: s.token()!, password: 'elevenchars' })
  expect(short.status).toBe(400)
  expect(await short.text()).toContain('at least 12 characters')

  const res = await s.setUp({ ...firstMember, token: s.token()!, homeCurrency: 'EUR' }, { accept: 'application/json' })
  expect(res.status).toBe(201)
  const me = await s.app.request('/api/me', { headers: { cookie: res.headers.get('set-cookie')!.split(';')[0]! } })
  expect(await me.json()).toMatchObject({ almirah: { homeCurrency: 'EUR' } })
})

test('once the first Member exists /setup is 404, including after a restart (HH-5, acceptance 3)', async () => {
  const s = await start()
  await s.setUp({ ...firstMember, token: s.token()! })
  expect((await s.app.request('/setup', {}, s.at('127.0.0.1'))).status).toBe(404)
  expect((await s.setUp({ ...firstMember, email: 'ravi@example.test', token: s.token()! })).status).toBe(404)

  const restarted = await start(s.dataDir)
  expect(restarted.token()).toBeUndefined()
  expect((await restarted.app.request('/setup', {}, restarted.at('127.0.0.1'))).status).toBe(404)
  expect((await restarted.setUp({ ...firstMember, token: 'f'.repeat(32) })).status).toBe(404)
})

test('a Member signs in with their password, each device getting its own session (HH-7, HH-9)', async () => {
  const s = await start()
  await s.setUp({ ...firstMember, token: s.token()! })
  const signIn = (pw: string) =>
    s.app.request('http://almirah.example.test/api/auth/sign-in/email', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://almirah.example.test' },
      body: JSON.stringify({ email: 'asha@example.test', password: pw }),
    })
  expect((await signIn('not the password')).status).toBe(401)
  const phone = await signIn(password)
  const laptop = await signIn(password)
  expect(phone.status).toBe(200)
  expect(phone.headers.get('set-cookie')).toMatch(/HttpOnly/i)
  expect(phone.headers.get('set-cookie')).toMatch(/Max-Age=31536000/) // a year: long-lived
  expect(phone.headers.get('set-cookie')!.split(';')[0]).not.toBe(laptop.headers.get('set-cookie')!.split(';')[0])
})

test('nobody can sign themselves up, and /api/me refuses a request with no session', async () => {
  const s = await start()
  await s.setUp({ ...firstMember, token: s.token()! })
  const res = await s.app.request('/api/auth/sign-up/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Mallory Example', email: 'mallory@example.test', password }),
  })
  expect(res.status).toBe(400)
  expect((await s.app.request('/api/me')).status).toBe(401)
})

test('the database file holds neither the cookie-signing secret nor the server private key in plain text (ADR 0007)', async () => {
  const s = await start()
  const res = await s.setUp({ ...firstMember, token: s.token()! })
  const authSecret = (await s.secrets.get('auth-secret', ALMIRAH))!
  const privateKey = (await s.secrets.get('server-private-key', ALMIRAH))!
  expect(authSecret.length).toBeGreaterThanOrEqual(32)
  expect(privateKey.length).toBeGreaterThanOrEqual(32)
  // The public key stays readable: QR codes carry it.
  const almirah = await s.db.selectFrom('almirah').selectAll().executeTakeFirstOrThrow()
  expect(almirah.public_key).toMatch(/^[\w-]{40,}$/)
  expect(Object.keys(almirah)).not.toContain('private_key')

  await s.db.destroy()
  // Every file SQLite wrote, including the write-ahead log.
  const raw = Buffer.concat(readdirSync(s.dataDir).map((file) => readFileSync(join(s.dataDir, file)))).toString('latin1')
  expect(raw).toContain('The Example Family') // the search does see plain text
  expect(raw).not.toContain(authSecret)
  expect(raw).not.toContain(privateKey)
  // Not as raw bytes either.
  expect(raw).not.toContain(Buffer.from(authSecret, 'hex').toString('latin1'))
  expect(raw).not.toContain(Buffer.from(privateKey, 'base64url').toString('latin1'))

  // The secret survives a restart, so the session made at setup still works.
  const restarted = await start(s.dataDir)
  const me = await restarted.app.request('/api/me', { headers: { cookie: res.headers.get('set-cookie')!.split(';')[0]! } })
  expect(me.status).toBe(200)
})
