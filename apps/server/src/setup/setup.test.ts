import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createApp } from '../app.ts'
import { openDatabase } from '../core/db/open.ts'
import { createAuth } from '../core/people/auth.ts'
import { ALMIRAH, createSecrets } from '../core/secrets/secrets.ts'
import { qrOf } from '../test-support.ts'

const MINUTE = 60_000
// The master key lives outside the database, so a restart has the same one.
const masterKey = randomBytes(32)
const password = 'made-up horse battery'
const setupPassword = 'made-up setup words'
const firstMember = { almirahName: 'The Example Family', name: 'Asha Example', email: 'asha@example.test', password }
const placeholder = /^SETUP_PASSWORD=(.*)$/m.exec(readFileSync(new URL('../../../../.env.example', import.meta.url), 'utf8'))![1]!

/**
 * A fresh server, with `setupPassword` from .env (null: none). `lines` is what it logged, `clock.now` is its time. `unlock(pw)` enters a setup password and
 * `pair()` returns the pairing token that a right one gives the setup form.
 */
async function start({ dataDir = mkdtempSync(join(tmpdir(), 'almirah-')), setupPassword: given = setupPassword as string | null, clientDir = undefined as string | undefined, publicUrl = undefined as string | undefined } = {}) {
  const db = await openDatabase({ dataDir, version: '1.2.3' })
  const lines: string[] = []
  const clock = { now: Date.parse('2026-01-01T00:00:00Z') }
  const secrets = createSecrets({ db, masterKey })
  const app = await createApp({ db, secrets, documentsDir: join(dataDir, 'documents'), clientDir, publicUrl, setupPassword: given ?? undefined, log: (line) => lines.push(line), now: () => clock.now })
  const unlock = (pw: string) => app.request('http://almirah.example.test/setup', { method: 'POST', body: new URLSearchParams({ setupPassword: pw }) })
  const pair = async (pw = given ?? loggedCode()!) => {
    const page = await (await unlock(pw)).text()
    return /name="token" value="([0-9a-f]{32})"/.exec(page)![1]!
  }
  const loggedCode = () => /\b[0-9a-f]{32}\b/.exec(lines.join('\n'))?.[0]
  const setUp = (fields: Record<string, string>, headers: Record<string, string> = {}) => app.request('/setup', { method: 'POST', body: new URLSearchParams(fields), headers })
  return { app, db, secrets, dataDir, clock, lines, unlock, pair, loggedCode, setUp }
}

test('/setup shows nothing but a setup password field, whoever asks (HH-1, HH-3)', async () => {
  const s = await start()
  const res = await s.app.request('/setup', {}, { incoming: { socket: { remoteAddress: '127.0.0.1' } } })
  expect(res.status).toBe(200)
  const page = await res.text()
  expect(page).toContain('name="setupPassword"')
  expect(page).not.toContain('<svg')
  expect(page).not.toContain('name="almirahName"')
})

test('the right setup password shows a QR code carrying the server URL, and the pairing token and public key in its fragment (HH-2, HH-3)', async () => {
  const s = await start()
  const res = await s.unlock(setupPassword)
  expect(res.status).toBe(200)
  const page = await res.text()
  expect(page).toContain('name="almirahName"')
  const token = /name="token" value="([0-9a-f]{32})"/.exec(page)![1]!
  expect(token).not.toBe(setupPassword)
  // The public key is known once setup has saved it; the QR on the page must be exactly this link.
  await s.setUp({ ...firstMember, token })
  const { public_key } = await s.db.selectFrom('almirah').select('public_key').executeTakeFirstOrThrow()
  const link = `http://almirah.example.test/setup#token=${token}&key=${public_key}`
  expect(page).toContain(await qrOf(link))
})

test('the QR code is not a link, and no page carrying a pairing token may be cached (HH-3)', async () => {
  const s = await start()
  const unlocked = await s.unlock(setupPassword)
  expect(unlocked.headers.get('cache-control')).toBe('no-store')
  expect(await unlocked.text()).not.toMatch(/<a\b/)
  const mistaken = await s.setUp({ ...firstMember, email: 'not an email', token: await s.pair() })
  expect(mistaken.status).toBe(400)
  expect(mistaken.headers.get('cache-control')).toBe('no-store')
})

test('a PUBLIC_URL that is not an http or https address stops the start, saying so (OPS-6)', async () => {
  await expect(start({ publicUrl: 'almirah.example.ts.net' })).rejects.toThrow(/PUBLIC_URL/)
})

test('with PUBLIC_URL set, better-auth is given it as its base URL; without it, none (OPS-6)', async () => {
  const db = await openDatabase({ dataDir: mkdtempSync(join(tmpdir(), 'almirah-')), version: '1.2.3' })
  const secrets = createSecrets({ db, masterKey })
  expect((await createAuth(db, secrets, Date.now, 'https://almirah.example.ts.net')).options.baseURL).toBe('https://almirah.example.ts.net')
  expect((await createAuth(db, secrets)).options.baseURL).toBeUndefined()
})

test('a wrong setup password shows no QR code and no form (HH-2)', async () => {
  const s = await start()
  const res = await s.unlock('not the setup password')
  expect(res.status).toBe(403)
  const page = await res.text()
  expect(page).not.toContain('<svg')
  expect(page).not.toContain('name="almirahName"')
})

test('a setup password or pairing token of the right length but with a multibyte character is refused, not an error (HH-2)', async () => {
  const s = await start()
  expect((await s.unlock('é'.padEnd(setupPassword.length, 'x'))).status).toBe(403)
  await s.pair()
  expect((await s.setUp({ ...firstMember, token: 'é'.padEnd(32, 'f') })).status).toBe(403)
})

test('with no setup password set, the server logs a 128-bit code that works as one (HH-2)', async () => {
  const a = await start({ setupPassword: null })
  const b = await start({ setupPassword: null })
  expect(a.loggedCode()).toMatch(/^[0-9a-f]{32}$/)
  expect(b.loggedCode()).not.toBe(a.loggedCode())
  expect((await a.unlock(a.loggedCode()!)).status).toBe(200)
})

test('a set setup password is never logged (OPS-6)', async () => {
  const s = await start()
  expect(s.lines.join('\n')).not.toContain(setupPassword)
  expect(s.loggedCode()).toBeUndefined()
})

test('after five wrong setup passwords, even the right one is refused for 15 minutes (HH-2)', async () => {
  const s = await start()
  for (let i = 0; i < 5; i++) expect((await s.unlock('not the setup password')).status).toBe(403)
  expect((await s.unlock(setupPassword)).status).toBe(429)
  s.clock.now += 14 * MINUTE
  expect((await s.unlock(setupPassword)).status).toBe(429)
  s.clock.now += 2 * MINUTE
  expect((await s.unlock(setupPassword)).status).toBe(200)
})

test('once a setup lockout ends, it takes five more wrong passwords to lock it again (HH-2)', async () => {
  const s = await start()
  for (let i = 0; i < 5; i++) await s.unlock('not the setup password')
  s.clock.now += 16 * MINUTE
  for (let i = 0; i < 4; i++) expect((await s.unlock('not the setup password')).status).toBe(403)
  expect((await s.unlock(setupPassword)).status).toBe(200)
})

test('setup stays shut while the setup password is the .env.example placeholder or under 12 characters (HH-2, OPS-6)', async () => {
  for (const weak of [placeholder, 'elevenchars']) {
    const s = await start({ setupPassword: weak })
    expect(s.lines.join('\n')).toContain('SETUP_PASSWORD')
    const page = await s.app.request('/setup')
    expect(page.status).toBe(503)
    expect(await page.text()).not.toContain('name="setupPassword"')
    expect((await s.unlock(weak)).status).toBe(503)
  }
})

test('setup needs a pairing token, and a made-up one fails and creates nothing (HH-2, acceptance 2)', async () => {
  const s = await start()
  expect((await s.setUp(firstMember)).status).toBe(403)
  expect((await s.setUp({ ...firstMember, token: 'f'.repeat(32) })).status).toBe(403)
  expect((await s.setUp({ ...firstMember, token: setupPassword })).status).toBe(403)
  expect((await s.app.request('/setup')).status).toBe(200) // still open
})

test('a pairing token expires 5 minutes after it was shown (HH-3)', async () => {
  const s = await start()
  const token = await s.pair()
  s.clock.now += 6 * MINUTE
  expect((await s.setUp({ ...firstMember, token })).status).toBe(403)
})

test('a pairing token works once: a second use, or a token shown before the latest, is refused (HH-3)', async () => {
  const s = await start()
  const older = await s.pair()
  const token = await s.pair()
  expect((await s.setUp({ ...firstMember, token: older })).status).toBe(403)
  // A mistake in the form does not use it up.
  expect((await s.setUp({ ...firstMember, email: 'not an email', token })).status).toBe(400)
  const [first, second] = await Promise.all([s.setUp({ ...firstMember, token }), s.setUp({ ...firstMember, email: 'ravi@example.test', token })])
  expect([first.status, second.status].sort()).toEqual([303, 403])
})

test('while the Almirah is being created, another unlock or creation is refused (HH-3, HH-6)', async () => {
  const s = await start()
  const creating = s.setUp({ ...firstMember, token: await s.pair() })
  await new Promise((resolve) => setTimeout(resolve, 0)) // it is past its checks, hashing the password
  const second = await s.unlock(setupPassword)
  expect(second.status).toBe(409)
  expect(await second.text()).not.toContain('name="token"')
  expect((await creating).status).toBe(303)
})

test('a second pairing token, issued before the first was used, cannot start a second creation (HH-3, HH-6)', async () => {
  const s = await start()
  const first = await s.pair()
  const creating = s.setUp({ ...firstMember, token: first })
  await new Promise((resolve) => setTimeout(resolve, 0))
  // Another operator unlocks too, then tries to create with what they were given.
  const page = await (await s.unlock(setupPassword)).text()
  const other = /name="token" value="([0-9a-f]{32})"/.exec(page)?.[1] ?? 'f'.repeat(32)
  const racing = await s.setUp({ ...firstMember, email: 'ravi@example.test', token: other })
  expect([403, 404, 409]).toContain(racing.status)
  expect((await creating).status).toBe(303)
  expect(await s.db.selectFrom('member').select('email').execute()).toEqual([{ email: 'asha@example.test' }])
})

test('setup 31 minutes after start fails, and a restart reopens it (HH-4, acceptance 2)', async () => {
  const s = await start()
  const token = await s.pair()
  s.clock.now += 31 * MINUTE
  expect((await s.setUp({ ...firstMember, token })).status).toBe(403)
  expect((await s.app.request('/setup')).status).toBe(403)
  expect((await s.unlock(setupPassword)).status).toBe(403)

  const restarted = await start({ dataDir: s.dataDir })
  expect((await restarted.setUp({ ...firstMember, token })).status).toBe(403) // the old token is dead
  expect((await restarted.setUp({ ...firstMember, token: await restarted.pair() })).status).toBe(303)
})

test('setup creates the Almirah and the first Member, and signs this device in (HH-6, HH-9)', async () => {
  const s = await start()
  const res = await s.setUp({ ...firstMember, token: await s.pair() })
  expect(res.status).toBe(303)
  expect(res.headers.get('location')).toBe('/')
  const cookie = res.headers.get('set-cookie')!
  expect(cookie).toMatch(/HttpOnly/i)

  const me = await s.app.request('/api/me', { headers: { cookie: cookie.split(';')[0]! } })
  expect(await me.json()).toEqual({
    member: { name: 'Asha Example', email: 'asha@example.test', role: 'full', personId: expect.any(String), totp: false, guardians: [] },
    almirah: { name: 'The Example Family', homeCurrency: 'INR' },
    demo: false,
  })
})

test('setup takes a Home currency, and refuses a password under 12 characters (HH-6, HH-7)', async () => {
  const s = await start()
  const token = await s.pair()
  const short = await s.setUp({ ...firstMember, token, password: 'elevenchars' })
  expect(short.status).toBe(400)
  expect(await short.text()).toContain('at least 12 characters')

  const res = await s.setUp({ ...firstMember, token, homeCurrency: 'EUR' }, { accept: 'application/json' })
  expect(res.status).toBe(201)
  const me = await s.app.request('/api/me', { headers: { cookie: res.headers.get('set-cookie')!.split(';')[0]! } })
  expect(await me.json()).toMatchObject({ almirah: { homeCurrency: 'EUR' } })
})

test('once the first Member exists /setup is 404, including after a restart (HH-5, acceptance 3)', async () => {
  const s = await start()
  await s.setUp({ ...firstMember, token: await s.pair() })
  expect((await s.app.request('/setup')).status).toBe(404)
  expect((await s.unlock(setupPassword)).status).toBe(404)
  expect((await s.setUp({ ...firstMember, email: 'ravi@example.test', token: 'f'.repeat(32) })).status).toBe(404)

  const restarted = await start({ dataDir: s.dataDir, setupPassword: null })
  expect(restarted.loggedCode()).toBeUndefined()
  expect((await restarted.app.request('/setup')).status).toBe(404)
  expect((await restarted.unlock('f'.repeat(32))).status).toBe(404)
  expect((await restarted.setUp({ ...firstMember, token: 'f'.repeat(32) })).status).toBe(404)
})

test('/setup stays 404 after a restart when the server also serves the web app (HH-5)', async () => {
  const s = await start()
  await s.setUp({ ...firstMember, token: await s.pair() })
  const clientDir = mkdtempSync(join(tmpdir(), 'almirah-web-'))
  writeFileSync(join(clientDir, 'index.html'), '<!doctype html><title>Made-up web app</title>')

  const restarted = await start({ dataDir: s.dataDir, clientDir })
  expect((await restarted.app.request('/')).status).toBe(200) // the web app is served
  expect((await restarted.app.request('/setup')).status).toBe(404)
  expect((await restarted.unlock(setupPassword)).status).toBe(404)
})

test('a Member signs in with their password, each device getting its own session (HH-7, HH-9)', async () => {
  const s = await start()
  await s.setUp({ ...firstMember, token: await s.pair() })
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
  await s.setUp({ ...firstMember, token: await s.pair() })
  const res = await s.app.request('/api/auth/sign-up/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Mallory Example', email: 'mallory@example.test', password }),
  })
  expect(res.status).toBe(404) // not on the list of sign-in endpoints the app uses (HH-32)
  expect((await s.app.request('/api/me')).status).toBe(401)
})

test('the database file holds neither the cookie-signing secret nor the server private key in plain text (ADR 0007)', async () => {
  const s = await start()
  const res = await s.setUp({ ...firstMember, token: await s.pair() })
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
  const restarted = await start({ dataDir: s.dataDir })
  const me = await restarted.app.request('/api/me', { headers: { cookie: res.headers.get('set-cookie')!.split(';')[0]! } })
  expect(me.status).toBe(200)
})
