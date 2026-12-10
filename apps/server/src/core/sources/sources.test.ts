import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'
import type { Db } from '../db/open.ts'
import { ALMIRAH } from '../secrets/secrets.ts'
import type { Viewer } from '../visibility/visibility.ts'
import { createFakeGoogle, type Delivery } from './fake-google.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const ASHA = 'asha@example.test'
const RAVI = 'ravi@example.test'
const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

/** A set-up Almirah whose Google client is entered, talking to a fake Google. */
async function start({ clientSet = true } = {}) {
  const google = createFakeGoogle()
  const clock = { now: Date.parse('2026-03-04T10:00:00Z') }
  const s = { ...(await startSignedIn(() => clock.now, undefined, undefined, google.fetch)), clock }
  if (clientSet) {
    await s.secrets.set('google-client-id', ALMIRAH, google.clientId)
    await s.secrets.set('google-client-secret', ALMIRAH, google.clientSecret)
  }
  type As = typeof s.signedIn
  /** The Member signed in as `as` goes through Google's consent screen as `address`. Returns the callback's answer. */
  const connect = async (as: As, address: string) => {
    const started: { url: string } = await (await s.app.request('/api/sources/gmail/connect', as(json('POST')))).json()
    const state = new URL(started.url).searchParams.get('state') ?? ''
    return s.app.request(`/api/sources/gmail/callback?${new URLSearchParams({ state, code: google.consent(address), scope: 'https://www.googleapis.com/auth/gmail.modify' })}`)
  }
  const track = (address: string, extra: Record<string, unknown> = {}, as: As = s.signedIn) => s.app.request('/api/sources/senders', as(json('POST', { address, area: 'finance', ...extra })))
  const deliver = (to: string, delivery: Partial<Delivery> & { from: string }) =>
    google.deliver(to, { subject: 'Made-up alert', text: 'Rs 100.00 debited from a made-up account', date: s.clock.now - MINUTE, ...delivery })
  /** Runs every job that is due, including those the first ones add. */
  const work = async () => {
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  const captures = async () => s.visibility.scoped<any>(await viewerOf(s, ASHA)).selectFrom('capture').selectAll().orderBy('id').execute()
  const connections = async (as: As = s.signedIn) => {
    const body: { connections: { name: string; address: string; status: string; testingClient: boolean }[]; clientSet: boolean; redirectUri: string } = await (await s.app.request('/api/sources/gmail', as())).json()
    return body
  }
  return { ...s, google, connect, track, deliver, work, captures, connections }
}

async function viewerOf(s: { db: Db }, email: string): Promise<Viewer> {
  const member = await s.db.selectFrom('member').select(['personId', 'role']).where('email', '=', email).executeTakeFirstOrThrow()
  return { personId: member.personId, role: member.role, guardianOf: [] }
}

test('connecting asks Google for the gmail.modify scope only, and for a refresh token (CAP-1)', async () => {
  const s = await start()
  const res = await s.app.request('http://almirah.example.test/api/sources/gmail/connect', s.signedIn(json('POST')))
  expect(res.status).toBe(200)
  const started: { url: string } = await res.json()
  const url = new URL(started.url)
  expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: s.google.clientId,
    redirect_uri: 'http://almirah.example.test/api/sources/gmail/callback',
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/gmail.modify',
    access_type: 'offline',
    prompt: 'consent',
    state: expect.stringMatching(/^[0-9a-f]{32}$/),
  })
})

test('connecting before the Google client is entered says what to do first (OPS-36)', async () => {
  const s = await start({ clientSet: false })
  const res = await s.app.request('/api/sources/gmail/connect', s.signedIn(json('POST')))
  expect(res.status).toBe(409)
  expect(await res.json()).toEqual({ error: expect.stringContaining('Google setup guide') })
  expect((await s.connections()).clientSet).toBe(false)
})

test('connecting needs a session', async () => {
  const s = await start()
  expect((await s.app.request('/api/sources/gmail/connect', json('POST'))).status).toBe(401)
  expect((await s.app.request('/api/sources/gmail')).status).toBe(401)
})

test('after consent the refresh token is kept as a secret and the access token nowhere on disk (CAP-2)', async () => {
  const s = await start()
  const res = await s.connect(s.signedIn, ASHA)
  expect(res.status).toBe(302)
  expect(res.headers.get('location')).toBe('/manage/sources?gmail=connected')
  const { personId } = await viewerOf(s, ASHA)
  expect(await s.secrets.get('gmail-refresh-token', personId)).toMatch(/^made-up-refresh-/)
  await s.work()
  expect(s.google.calls.some((call) => call.startsWith('GET gmail.googleapis.com/gmail/v1/users/me/messages'))).toBe(true)
  const onDisk = ['almirah.db', 'almirah.db-wal'].map((file) => readFileSync(join(s.dataDir, file)).toString('latin1')).join('')
  expect(onDisk).not.toContain('made-up-access-')
  expect(onDisk).not.toContain('made-up-refresh-')
  expect((await s.connections()).connections).toEqual([{ personId, name: 'Asha Example', address: ASHA, status: 'connected', testingClient: false }])
})

test('a callback with an unknown, used or late state connects nothing', async () => {
  const s = await start()
  const started: { url: string } = await (await s.app.request('/api/sources/gmail/connect', s.signedIn(json('POST')))).json()
  const state = new URL(started.url).searchParams.get('state') ?? ''
  const callback = (query: Record<string, string>) => s.app.request(`/api/sources/gmail/callback?${new URLSearchParams(query)}`)
  expect((await callback({ state: 'f'.repeat(32), code: s.google.consent(ASHA) })).headers.get('location')).toBe('/manage/sources?gmail=failed')
  // Google sends `error` when the person says no.
  expect((await callback({ state, error: 'access_denied' })).headers.get('location')).toBe('/manage/sources?gmail=failed')
  expect((await callback({ state, code: s.google.consent(ASHA) })).headers.get('location')).toBe('/manage/sources?gmail=failed')
  const late: { url: string } = await (await s.app.request('/api/sources/gmail/connect', s.signedIn(json('POST')))).json()
  s.clock.now += 11 * MINUTE
  expect((await callback({ state: new URL(late.url).searchParams.get('state') ?? '', code: s.google.consent(ASHA) })).headers.get('location')).toBe('/manage/sources?gmail=failed')
  expect((await s.connections()).connections).toEqual([])
})

test('every Member sees each connection and its state; the redirect address for the guide is given (CAP-14, OPS-36)', async () => {
  const s = await start()
  const asRavi = await s.join()
  await s.connect(asRavi, RAVI)
  const seen = await s.connections()
  expect(seen.connections.map(({ name, status }) => ({ name, status }))).toEqual([{ name: 'Ravi Example', status: 'connected' }])
  expect(seen.clientSet).toBe(true)
  expect(seen.redirectUri).toBe('http://localhost/api/sources/gmail/callback')
})

test('tracking a sender fetches its mail, and only its mail, for every connected Member (CAP-7, CAP-10, CAP-14, acceptance 2)', async () => {
  const s = await start()
  const asRavi = await s.join()
  await s.connect(s.signedIn, ASHA)
  await s.connect(asRavi, RAVI)
  const tracked = s.deliver(ASHA, { from: 'alerts@made-up-bank.example' })
  const fromDomain = s.deliver(RAVI, { from: 'cards@made-up-card.example' })
  const other = s.deliver(ASHA, { from: 'friend@example.test', subject: 'Dinner?', text: 'Private words' })
  await s.work()
  expect(s.google.fetched()).toEqual([])

  expect((await s.track('alerts@made-up-bank.example')).status).toBe(201)
  expect((await s.track('made-up-card.example')).status).toBe(201)
  await s.work()
  expect(s.google.fetched().sort()).toEqual([tracked, fromDomain].sort())
  expect(s.google.fetched()).not.toContain(other)
  expect(s.google.labelsOf(ASHA, other)).toEqual(['INBOX'])

  // The Person a message belongs to is the Member whose inbox it came from, and it is Private to them until routed.
  const asha = await viewerOf(s, ASHA)
  const ravi = await viewerOf(s, RAVI)
  const mine = await s.visibility.scoped<any>(asha).selectFrom('capture').selectAll().execute()
  expect(mine).toEqual([expect.objectContaining({ person_id: asha.personId, private: 1, kind: 'unmatched', source: 'gmail', status: 'new', raw_text: expect.stringContaining('Rs 100.00 debited') })])
  expect(mine[0].raw_text).toContain('From: Made-up Sender <alerts@made-up-bank.example>')
  expect(mine[0].raw_text).toContain('Subject: Made-up alert')
  const ravis = await s.visibility.scoped<any>(ravi).selectFrom('capture').selectAll().execute()
  expect(ravis).toEqual([expect.objectContaining({ person_id: ravi.personId })])
})

test('every handled message is labelled Almirah/Processed, or Almirah/Failed when no Capture could be made (CAP-13)', async () => {
  const s = await start()
  await s.connect(s.signedIn, ASHA)
  await s.track('made-up-bank.example')
  const good = s.deliver(ASHA, { from: 'alerts@made-up-bank.example' })
  const html = s.deliver(ASHA, { from: 'alerts@made-up-bank.example', text: undefined, html: '<p>Rs 200.00 debited</p>' })
  const empty = s.deliver(ASHA, { from: 'alerts@made-up-bank.example', text: undefined })
  await s.work()
  expect(s.google.labelsOf(ASHA, good)).toEqual(['INBOX', 'Almirah/Processed'])
  expect(s.google.labelsOf(ASHA, html)).toEqual(['INBOX', 'Almirah/Processed'])
  expect(s.google.labelsOf(ASHA, empty)).toEqual(['INBOX', 'Almirah/Failed'])
  expect((await s.captures()).map((c) => c.raw_text)).toEqual([expect.stringContaining('Rs 100.00'), expect.stringContaining('<p>Rs 200.00 debited</p>')])
})

test('every 5 minutes new mail from Tracked senders is fetched; handled mail is not asked for again (CAP-9)', async () => {
  const s = await start()
  await s.connect(s.signedIn, ASHA)
  await s.track('made-up-bank.example')
  await s.work()
  const later = s.deliver(ASHA, { from: 'alerts@made-up-bank.example', date: s.clock.now + MINUTE })
  s.clock.now += 4 * MINUTE
  await s.work()
  expect(s.google.fetched()).not.toContain(later)
  s.clock.now += MINUTE
  await s.work()
  expect(s.google.fetched()).toEqual([later])
  s.clock.now += 5 * MINUTE
  await s.work()
  expect(s.google.fetched()).toEqual([later])
  // The search itself leaves out what was handled and what is marked Skip.
  const searches = s.google.calls.filter((call) => call.includes('/messages?'))
  expect(new URL(`https://${searches.at(-1)?.replace(/^GET /, '')}`).searchParams.get('q')).toMatch(/^\{from:made-up-bank\.example label:almirah-include\} -label:almirah-skip -label:almirah-processed -label:almirah-failed after:\d+$/)
})

test('a message labelled Almirah/Include is fetched from any sender; one labelled Almirah/Skip never is (CAP-10, CAP-11)', async () => {
  const s = await start()
  await s.connect(s.signedIn, ASHA)
  await s.track('made-up-bank.example')
  await s.work()
  const included = s.deliver(ASHA, { from: 'someone@made-up-shop.example', labels: ['Almirah/Include'], date: s.clock.now + MINUTE })
  const skipped = s.deliver(ASHA, { from: 'alerts@made-up-bank.example', labels: ['Almirah/Skip'], date: s.clock.now + MINUTE })
  s.clock.now += 5 * MINUTE
  await s.work()
  expect(s.google.fetched()).toEqual([included])
  expect(s.google.fetched()).not.toContain(skipped)
})

test('the same message delivered twice makes one Capture (CAP-12, acceptance 3)', async () => {
  const s = await start()
  await s.connect(s.signedIn, ASHA)
  const first = s.deliver(ASHA, { from: 'alerts@made-up-bank.example', messageId: '<made-up-1@mail.example.test>' })
  const second = s.deliver(ASHA, { from: 'alerts@made-up-bank.example', messageId: '<made-up-1@mail.example.test>' })
  await s.track('made-up-bank.example')
  await s.work()
  expect(await s.captures()).toHaveLength(1)
  // Both are marked handled, so neither is asked for again.
  expect(s.google.labelsOf(ASHA, first)).toContain('Almirah/Processed')
  expect(s.google.labelsOf(ASHA, second)).toContain('Almirah/Processed')
})

test('backfill reaches back 24 months, or the depth chosen when the sender is added (CAP-8)', async () => {
  const s = await start()
  await s.connect(s.signedIn, ASHA)
  const at = (days: number) => s.deliver(ASHA, { from: 'alerts@made-up-bank.example', date: s.clock.now - days * DAY })
  const recent = at(100)
  const old = at(700)
  const tooOld = at(760)
  const cards = (days: number) => s.deliver(ASHA, { from: 'cards@made-up-card.example', date: s.clock.now - days * DAY })
  const recentCard = cards(100)
  const oldCard = cards(200)
  await s.track('made-up-bank.example')
  await s.track('made-up-card.example', { months: 6 })
  await s.work()
  expect(s.google.fetched().sort()).toEqual([recent, old, recentCard].sort())
  expect(s.google.fetched()).not.toContain(tooOld)
  expect(s.google.fetched()).not.toContain(oldCard)
})

test('connecting fetches the Tracked senders\' mail of the last 24 months', async () => {
  const s = await start()
  await s.track('made-up-bank.example')
  const old = s.deliver(ASHA, { from: 'alerts@made-up-bank.example', date: s.clock.now - 300 * DAY })
  await s.connect(s.signedIn, ASHA)
  await s.work()
  expect(s.google.fetched()).toEqual([old])
})

test('disconnecting deletes the token, stops fetching, and keeps the Captures (CAP-3)', async () => {
  const s = await start()
  await s.connect(s.signedIn, ASHA)
  await s.track('made-up-bank.example')
  s.deliver(ASHA, { from: 'alerts@made-up-bank.example' })
  await s.work()
  expect(await s.captures()).toHaveLength(1)

  expect((await s.app.request('/api/sources/gmail', s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  const { personId } = await viewerOf(s, ASHA)
  expect(await s.secrets.get('gmail-refresh-token', personId)).toBeUndefined()
  expect((await s.connections()).connections).toEqual([expect.objectContaining({ status: 'disconnected' })])
  const calls = s.google.calls.length
  s.deliver(ASHA, { from: 'alerts@made-up-bank.example', date: s.clock.now + MINUTE })
  s.clock.now += 10 * MINUTE
  await s.work()
  expect(s.google.calls.length).toBe(calls)
  expect(await s.captures()).toHaveLength(1)
})

test('when Google rejects the token, fetching stops and the Member is asked to reconnect (CAP-4)', async () => {
  const s = await start()
  await s.connect(s.signedIn, ASHA)
  await s.track('made-up-bank.example')
  await s.work()
  s.google.revoke(ASHA)
  s.clock.now += 2 * DAY
  await s.work()
  expect((await s.connections()).connections).toEqual([expect.objectContaining({ status: 'rejected', testingClient: false })])
  expect(await s.jobs.failed()).toEqual([])
  const calls = s.google.calls.length
  s.clock.now += 10 * MINUTE
  await s.work()
  expect(s.google.calls.length).toBe(calls)

  // Reconnecting starts fetching again.
  await s.connect(s.signedIn, ASHA)
  expect((await s.connections()).connections).toEqual([expect.objectContaining({ status: 'connected' })])
})

test('a token that stops working seven days after connecting is the sign of a Google client still in Testing (OPS-37)', async () => {
  const s = await start()
  await s.connect(s.signedIn, ASHA)
  await s.work()
  s.google.revoke(ASHA)
  s.clock.now += 7 * DAY
  await s.work()
  expect((await s.connections()).connections).toEqual([expect.objectContaining({ status: 'rejected', testingClient: true })])
})

test('when Google cannot be reached, the fetch is retried later and nothing is lost (OPS-32)', async () => {
  const google = createFakeGoogle()
  let down = false
  const s = await startSignedIn(undefined, undefined, undefined, (input, init) => (down ? Promise.reject(new Error('made-up network failure')) : google.fetch(input, init)))
  await s.secrets.set('google-client-id', ALMIRAH, google.clientId)
  await s.secrets.set('google-client-secret', ALMIRAH, google.clientSecret)
  const started: { url: string } = await (await s.app.request('/api/sources/gmail/connect', s.signedIn(json('POST')))).json()
  await s.app.request(`/api/sources/gmail/callback?${new URLSearchParams({ state: new URL(started.url).searchParams.get('state') ?? '', code: google.consent(ASHA) })}`)
  await s.app.request('/api/sources/senders', s.signedIn(json('POST', { address: 'made-up-bank.example', area: 'finance' })))
  const id = google.deliver(ASHA, { from: 'alerts@made-up-bank.example', subject: 'Made-up alert', text: 'Rs 1.00', date: s.clock.now - MINUTE })
  down = true
  await s.jobs.tick()
  down = false
  s.clock.now += MINUTE
  await s.jobs.tick()
  expect(google.labelsOf(ASHA, id)).toContain('Almirah/Processed')
})

test('Tracked senders are one shared list: each has an address or domain, an Area and who added it (CAP-5)', async () => {
  const s = await start()
  const asRavi = await s.join()
  await s.track('Alerts@Made-up-Bank.example')
  await s.track('made-up-card.example', {}, asRavi)
  const listed: { senders: unknown[] } = await (await s.app.request('/api/sources/senders', asRavi())).json()
  expect(listed.senders).toEqual([
    { id: expect.any(String), address: 'alerts@made-up-bank.example', area: 'finance', addedBy: 'Asha Example', builtIn: false },
    { id: expect.any(String), address: 'made-up-card.example', area: 'finance', addedBy: 'Ravi Example', builtIn: false },
  ])
  // Tracking it again changes nothing.
  expect((await s.track('made-up-card.example')).status).toBe(200)
  const again: { senders: unknown[] } = await (await s.app.request('/api/sources/senders', asRavi())).json()
  expect(again.senders).toHaveLength(2)
  for (const address of ['', 'not an address', 'a@b@c.example', '.example']) expect((await s.track(address)).status, address).toBe(400)
  expect((await s.track('made-up-shop.example', { area: '' })).status).toBe(400)
  for (const months of [0, 241, 1.5, '6']) expect((await s.track('made-up-shop.example', { months })).status, String(months)).toBe(400)
  expect((await s.app.request('/api/sources/senders', json('POST', { address: 'made-up-shop.example', area: 'finance' }))).status).toBe(401)
})

test('the built-in senders for the v1 banks, depositories and registrars are offered, and tracked once confirmed (CAP-6)', async () => {
  const s = await start()
  const listed: { builtIn: { address: string; name: string }[] } = await (await s.app.request('/api/sources/senders', s.signedIn())).json()
  expect(listed.builtIn.map((sender) => `${sender.name} ${sender.address}`)).toEqual([
    'HDFC Bank hdfcbank.bank.in',
    'HDFC Bank hdfcbank.net',
    'ICICI Bank icici.bank.in',
    'ICICI Bank icicibank.com',
    'IDFC FIRST Bank idfcfirst.bank.in',
    'IDFC FIRST Bank idfcfirstbank.com',
    'Kotak Mahindra Bank kotak.bank.in',
    'Kotak Mahindra Bank kotak.com',
    'CDSL cdslindia.com',
    'NSDL nsdl.co.in',
    'CAMS camsonline.com',
    'KFintech kfintech.com',
  ])
  const hdfc = listed.builtIn[0]!
  await s.track(hdfc.address)
  const after: { senders: { builtIn: boolean }[]; builtIn: unknown[] } = await (await s.app.request('/api/sources/senders', s.signedIn())).json()
  expect(after.senders).toEqual([expect.objectContaining({ address: hdfc.address, builtIn: true })])
  expect(after.builtIn).toHaveLength(11)
})

test("a Limited Member connects, reads and disconnects only their own Gmail; the Tracked senders and the Google client are a Full Member's (HH-30, HH-32, CAP-33)", async () => {
  const s = await start()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  await s.connect(s.signedIn, ASHA)
  expect((await s.connect(asKavi, 'kavi@example.test')).headers.get('location')).toBe('/manage/sources?gmail=connected')
  expect((await s.connections(asKavi)).connections.map((c) => c.name)).toEqual(['Kavi Example'])
  expect((await s.connections()).connections.map((c) => c.name)).toEqual(['Asha Example', 'Kavi Example'])

  expect((await s.track('made-up-bank.example', {}, asKavi)).status).toBe(403)
  expect((await s.app.request('/api/secrets/google-client-id', asKavi(json('PUT', { value: 'made-up-other.example' })))).status).toBe(403)

  expect((await s.app.request('/api/sources/gmail', asKavi({ method: 'DELETE' }))).status).toBe(204)
  expect((await s.connections()).connections.map(({ name, status }) => ({ name, status }))).toEqual([
    { name: 'Asha Example', status: 'connected' },
    { name: 'Kavi Example', status: 'disconnected' },
  ])
})

test('when a Member leaves, their Gmail connection and its token are deleted, never handed over, and their Captures go with their Private records (HH-27, HH-28, CAP-3)', async () => {
  const s = await start()
  const asRavi = await s.join()
  await s.connect(asRavi, RAVI)
  await s.track('made-up-bank.example')
  s.deliver(RAVI, { from: 'alerts@made-up-bank.example' })
  await s.work()
  const ravi = await viewerOf(s, RAVI)
  expect(await s.visibility.scoped<any>(ravi).selectFrom('capture').selectAll().execute()).toHaveLength(1)

  const leaving: { digest: string; shared: { table: string }[]; archive: { records: Record<string, unknown[]> } } = await (await s.app.request('/api/members/me/archive', asRavi())).json()
  expect(leaving.shared.map((record) => record.table)).not.toContain('gmail_connection')
  expect(leaving.archive.records.capture).toHaveLength(1)
  expect((await s.app.request('/api/members/me/leave', asRavi(json('POST', { digest: leaving.digest, owners: {} })))).status).toBe(200)

  expect(await s.secrets.get('gmail-refresh-token', ravi.personId)).toBeUndefined()
  expect((await s.connections()).connections).toEqual([])
  expect(await s.db.selectFrom('capture').select('id').where('person_id', '=', ravi.personId).execute()).toEqual([])
  // Nothing more is fetched from the inbox of someone who left.
  const calls = s.google.calls.length
  s.deliver(RAVI, { from: 'alerts@made-up-bank.example', date: s.clock.now + MINUTE })
  s.clock.now += 10 * MINUTE
  await s.work()
  expect(s.google.calls.length).toBe(calls)
})
