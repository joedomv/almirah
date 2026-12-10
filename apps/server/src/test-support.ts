import { serve } from '@hono/node-server'
import { randomBytes } from 'node:crypto'
import QRCode from 'qrcode'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pkg from '../package.json' with { type: 'json' }
import { createApp, migrations } from './app.ts'
import { openDatabase } from './core/db/open.ts'
import { createJobs } from './core/jobs/jobs.ts'
import { createSecrets } from './core/secrets/secrets.ts'
import { createVisibility } from './core/visibility/visibility.ts'
import { hdfcUpiDebit } from './areas/finance/parsers/hdfc-upi-debit.ts'
import { iciciCardPayment } from './areas/finance/parsers/icici-card-payment.ts'
import { viewerOf } from './core/people/viewer.ts'
import { ALMIRAH } from './core/secrets/secrets.ts'
import { addressOf, type Message } from './core/sources/capturing.ts'
import { createFakeGoogle } from './core/sources/fake-google.ts'

/** A request's init, with its headers as a plain record so a test can read them back. */
type Signed = RequestInit & { headers: Record<string, string> }
type As = (init?: RequestInit) => Signed
const withCookie =
  (cookie: string): As =>
  (init = {}) => ({ ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), cookie } })
const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** The SVG the setup page draws for a QR code carrying `text`, so a test can check what a QR on a page holds. */
export const qrOf = (text: string): Promise<string> => QRCode.toString(text, { type: 'svg', margin: 2 })

/** The setup password every test server is started with. */
export const SETUP_PASSWORD = 'made-up setup words'

/** For tests: a server nobody has set up yet, with SETUP_PASSWORD. `publicUrl` is PUBLIC_URL. */
export async function startFresh({ now, clientDir, publicUrl, googleFetch }: { now?: () => number; clientDir?: string; publicUrl?: string; googleFetch?: typeof fetch } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))
  const db = await openDatabase({ dataDir, version: pkg.version, migrations })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })
  const visibility = createVisibility(db)
  const clock = { now: Date.now() }
  const time = now ?? (() => clock.now)
  // Never started: a test runs what is due with `jobs.tick()`.
  const jobs = createJobs({ db, now: time, log: () => {} })
  const app = await createApp({ db, secrets, documentsDir: join(dataDir, 'documents'), visibility, jobs, clientDir, publicUrl, googleFetch, setupPassword: SETUP_PASSWORD, now: time, log: () => {} })
  return { app, db, secrets, visibility, jobs, dataDir, clock }
}

/**
 * For tests: a set-up server, and `signedIn(init)`, which adds the first Member's session to a request. Its time is `clock.now`, or `now` when given.
 * With `clientDir` it also serves the built web app, and `listen()` puts it on a real port for the end-to-end test. `publicUrl` is PUBLIC_URL.
 * `googleFetch` stands in for Google: pass a `createFakeGoogle()`'s `fetch`.
 */
export async function startSignedIn(now?: () => number, clientDir?: string, publicUrl?: string, googleFetch?: typeof fetch) {
  const fresh = await startFresh({ now, clientDir, publicUrl, googleFetch })
  const { app } = fresh
  const unlocked = await (await app.request('/setup', { method: 'POST', body: new URLSearchParams({ setupPassword: SETUP_PASSWORD }) })).text()
  const token = /name="token" value="([0-9a-f]{32})"/.exec(unlocked)![1]!
  const res = await app.request('/setup', {
    method: 'POST',
    body: new URLSearchParams({ token, almirahName: 'The Example Family', name: 'Asha Example', email: 'asha@example.test', password: 'made-up horse battery' }),
  })
  const signedIn = withCookie(res.headers.get('set-cookie')!.split(';')[0]!)
  // "Later" for backups, as a first Member may choose, so a test can connect Gmail (APP-26).
  await app.request('/api/backups/later', signedIn({ method: 'POST' }))

  /** Another Member joins by invite, as a Full Member unless `role` says otherwise, and signs in: returns what `signedIn` is for the first Member. */
  const join_ = async (name = 'Ravi Example', email = 'ravi@example.test', role: 'full' | 'limited' = 'full'): Promise<As> => {
    const password = 'made-up correct staple'
    const invite: { link: string } = await (await app.request('/api/invites', signedIn(json({ server: 'https://almirah.example.test', role })))).json()
    await app.request('/api/invites/accept', json({ token: new URL(invite.link).searchParams.get('token'), name, email, password }))
    const origin = 'http://almirah.example.test'
    const session = await app.request(`${origin}/api/auth/sign-in/email`, { ...json({ email, password }), headers: { 'content-type': 'application/json', origin } })
    return withCookie(session.headers.get('set-cookie')!.split(';')[0]!)
  }
  /** Serves the app on a free port of this machine. Call `close()` when done. */
  const listen = () =>
    new Promise<{ origin: string; close: () => void }>((resolve) => {
      const server = serve({ fetch: app.fetch, port: 0 }, ({ port }) => resolve({ origin: `http://localhost:${port}`, close: () => void server.close() }))
    })
  return { ...fresh, signedIn, join: join_, listen }
}

/** A one-page PDF with made-up text, locked when asked (CAP-31). */
export { madeUpPdf } from './core/documents/made-up-pdf.ts'

/** A fake Google (OAuth and Gmail) for tests: pass its `fetch` to `startSignedIn`. */
export { createFakeGoogle }

/** A parsing rule with its made-up fixtures, for tests that deliver a real wording as mail (CAP-20). */
export { hdfcUpiDebit, iciciCardPayment }

/** A JSON request's init, for `app.request`. */
export const jsonInit = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

/** Asha and Ravi, both Full Members; Asha's Gmail is connected and the domains of HDFC, ICICI and IDFC FIRST Bank are Tracked. */
export async function startWithAlerts() {
  const google = createFakeGoogle()
  const clock = { now: Date.parse('2026-12-06T10:00:00Z') }
  const s = await startSignedIn(() => clock.now, undefined, undefined, google.fetch)
  const asRavi = await s.join()
  await s.secrets.set('google-client-id', ALMIRAH, google.clientId)
  await s.secrets.set('google-client-secret', ALMIRAH, google.clientSecret)
  for (const address of ['hdfcbank.bank.in', 'hdfcbank.net', 'icici.bank.in', 'icicibank.com', 'idfcfirst.bank.in', 'idfcfirstbank.com']) await s.app.request('/api/sources/senders', s.signedIn(jsonInit('POST', { address, area: 'finance' })))
  type As = typeof s.signedIn
  /** The Member signed in as `as` connects the Gmail at `address` (CAP-1). */
  const connect = async (as: As, address: string) => {
    const started: { url: string } = await (await s.app.request('/api/sources/gmail/connect', as(jsonInit('POST')))).json()
    const state = new URL(started.url).searchParams.get('state') ?? ''
    await s.app.request(`/api/sources/gmail/callback?${new URLSearchParams({ state, code: google.consent(address, started.url) })}`)
    await s.app.request('/api/sources/gmail/confirm', as(jsonInit('POST')))
  }
  await connect(s.signedIn, 'asha@example.test')
  /** An alert arrives in an inbox, Asha's unless named, and the jobs run until nothing is due. Returns its Gmail id. */
  const arrives = async (alert: Message & { subject: string; messageId?: string } = hdfcUpiDebit.fixtures[0]!, to = 'asha@example.test') => {
    const id = google.deliver(to, { from: addressOf(alert.from), subject: alert.subject, text: alert.text, html: alert.html, messageId: alert.messageId, date: clock.now - 60_000 })
    clock.now += 5 * 60_000
    for (let i = 0; i < 5; i++) await s.jobs.tick()
    return id
  }
  const get = async <T>(path: string, as: As = s.signedIn): Promise<T> => (await s.app.request(path, as())).json()
  const ashaPerson = (await get<{ member: { personId: string } }>('/api/me')).member.personId
  const raviPerson = (await get<{ member: { personId: string } }>('/api/me', asRavi)).member.personId
  /** What a Person can read of a table through scoped(viewer), with the Viewer built as the server builds it. */
  const seen = async (personId: string, table: string) => {
    const member = await s.db.selectFrom('member').select(['personId', 'role']).where('personId', '=', personId).executeTakeFirstOrThrow()
    return s.visibility.scoped<any>(await viewerOf(s.db, member)).selectFrom(table).selectAll().execute()
  }
  return { ...s, clock, google, asRavi, connect, arrives, get, ashaPerson, raviPerson, seen }
}


/** For tests: the files in a tar archive, by name. Reads ustar headers only, which is all the leaving archive writes. */
export function untar(tar: Uint8Array): Record<string, Buffer> {
  const bytes = Buffer.from(tar)
  const files: Record<string, Buffer> = {}
  for (let at = 0; at + 512 <= bytes.length; ) {
    const header = bytes.subarray(at, at + 512)
    if (header.every((byte) => byte === 0)) break
    const field = (from: number, length: number) => header.subarray(from, from + length).toString('latin1').replace(/\0.*$/s, '')
    const size = parseInt(field(124, 12).trim(), 8)
    const name = [field(345, 155), field(0, 100)].filter(Boolean).join('/')
    files[name] = bytes.subarray(at + 512, at + 512 + size)
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files
}
