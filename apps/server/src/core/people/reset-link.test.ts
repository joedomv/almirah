import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { migrations } from '../../app.ts'
import { startSignedIn } from '../../test-support.ts'
import { openDatabase } from '../db/open.ts'
import { storedResetIdentifier } from './auth.ts'

const password = 'made-up horse battery'
const newPassword = 'made-up staple correct'
type Started = Awaited<ReturnType<typeof startSignedIn>>

const signIn = (s: Started, given: string) =>
  s.app.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'asha@example.test', password: given }),
  })

const askForLink = (s: Started, email: string, init = s.signedIn()) =>
  s.app.request('https://almirah.example.test/api/reset-links', {
    ...init,
    method: 'POST',
    headers: { ...init.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  })

const choose = (s: Started, link: string, chosen: string) =>
  s.app.request('/reset-password', { method: 'POST', body: new URLSearchParams({ token: new URL(link).searchParams.get('token')!, password: chosen }) })

async function linkFor(s: Started): Promise<string> {
  const res = await askForLink(s, 'Asha@example.test')
  expect(res.status).toBe(201)
  const { link }: { link: string } = await res.json()
  return link
}

test('a signed-in Member creates a reset link, and it sets a new password once (HH-12)', async () => {
  const s = await startSignedIn()
  const link = await linkFor(s)
  expect(link).toMatch(/^https:\/\/almirah\.example\.test\/reset-password\?token=[\w-]{32}$/)

  const page = await s.app.request(link)
  expect(page.status).toBe(200)
  // The page has a labelled box for the new password (APP-23).
  expect(await page.text()).toMatch(/<label>New password, at least 12 characters\s*<input name="password" type="password"/)

  const done = await choose(s, link, newPassword)
  expect(done.status).toBe(200)
  expect(await done.text()).toContain('Your password is changed')
  expect((await signIn(s, password)).status).toBe(401)
  expect((await signIn(s, newPassword)).status).toBe(200)
  // The lost password may be in someone else's hands: every device signs in again.
  expect((await s.app.request('/api/me', s.signedIn())).status).toBe(401)

  // Single use.
  const again = await choose(s, link, 'made-up third password')
  expect(again.status).toBe(400)
  expect(await again.text()).toMatch(/role="alert"/)
  expect((await signIn(s, newPassword)).status).toBe(200)
})

test('a reset link needs a session to create, and a Member to be for (HH-12)', async () => {
  const s = await startSignedIn()
  expect((await askForLink(s, 'asha@example.test', { headers: {} })).status).toBe(401)
  expect((await askForLink(s, 'nobody@example.test')).status).toBe(404)
})

test('a short password is refused and the link still works afterwards (HH-7, HH-12)', async () => {
  const s = await startSignedIn()
  const link = await linkFor(s)
  expect((await choose(s, link, 'too short')).status).toBe(400)
  expect((await signIn(s, password)).status).toBe(200)
  expect((await choose(s, link, newPassword)).status).toBe(200)
})

test('a reset link stops working after an hour, and when a newer one is made (HH-12)', async () => {
  const s = await startSignedIn()
  s.clock.now -= 61 * 60_000
  const old = await linkFor(s)
  expect((await choose(s, old, newPassword)).status).toBe(400)

  s.clock.now = Date.now()
  const first = await linkFor(s)
  const second = await linkFor(s)
  expect((await choose(s, first, newPassword)).status).toBe(400)
  expect((await choose(s, second, newPassword)).status).toBe(200)
})

test('a reset ends the refusal from too many wrong passwords (HH-11, HH-12)', async () => {
  const s = await startSignedIn()
  const link = await linkFor(s)
  for (let i = 0; i < 5; i++) await signIn(s, 'not the password')
  expect((await signIn(s, password)).status).toBe(429)
  expect((await choose(s, link, newPassword)).status).toBe(200)
  expect((await signIn(s, newPassword)).status).toBe(200)
})

test('the operator runs `almirah reset-password` and gets a link that works (HH-12)', async () => {
  const s = await startSignedIn()
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [new URL('../../cli.ts', import.meta.url).pathname, ...args], {
      env: { ...process.env, DATA_DIR: s.dataDir },
      encoding: 'utf8',
      stdio: 'pipe',
    })
  const out = run('reset-password', 'asha@example.test')
  const path = /\/reset-password\?token=[\w-]+/.exec(out)![0]
  expect(out).toContain('one hour')
  expect((await choose(s, `https://almirah.example.test${path}`, newPassword)).status).toBe(200)
  expect((await signIn(s, newPassword)).status).toBe(200)

  expect(() => run('reset-password', 'nobody@example.test')).toThrow(/No Member signs in with nobody@example\.test/)
  expect(() => run('nonsense')).toThrow(/almirah reset-password <email>/)
}, 20_000) // it starts the command three times

test('the database holds only a digest of a reset link, never the link itself (HH-12, ADR 0007)', async () => {
  const s = await startSignedIn()
  const token = new URL(await linkFor(s)).searchParams.get('token')!
  const rows = await s.db.selectFrom('verification').selectAll().execute()
  expect(rows.length).toBeGreaterThan(0)
  expect(JSON.stringify(rows)).not.toContain(token)
})

test('with PUBLIC_URL set, a reset link is built from it, not from the address the request came in on (HH-12, OPS-6)', async () => {
  const s = await startSignedIn(undefined, undefined, 'https://almirah.example.ts.net')
  const res = await s.app.request('http://10.0.0.5:8080/api/reset-links', s.signedIn({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'asha@example.test' }) }))
  const { link }: { link: string } = await res.json()
  expect(new URL(link).origin).toBe('https://almirah.example.ts.net')
})

test('upgrading deletes a reset link stored in the old, plain form, and keeps one stored as a digest (HH-12, ADR 0007)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))
  const before = Object.fromEntries(Object.entries(migrations).filter(([name]) => name < '0008'))
  const at = '2026-01-01T00:00:00.000Z'
  const row = (id: string, identifier: string) => ({ id, identifier, value: 'made-up-member', expiresAt: '2099-01-01T00:00:00.000Z', createdAt: at, updatedAt: at })
  const old = await openDatabase({ dataDir, version: '0.0.1', migrations: before })
  await old.insertInto('verification').values([
    row('made-up-plain', 'reset-password:' + 'madeUpPlainToken'.repeat(2)),
    row('made-up-digest', storedResetIdentifier('reset-password:' + 'madeUpNewerToken'.repeat(2))),
    row('made-up-other', 'made-up-other-verification'),
  ]).execute()
  await old.destroy()

  const upgraded = await openDatabase({ dataDir, version: '0.0.2', migrations })
  expect((await upgraded.selectFrom('verification').select('id').orderBy('id').execute()).map((r) => r.id)).toEqual(['made-up-digest', 'made-up-other'])
  await upgraded.destroy()
})
