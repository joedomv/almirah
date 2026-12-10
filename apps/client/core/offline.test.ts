// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fakeFetch } from '../test-support'
import { api, chooseServer, contactsRegained, documentCalls, endSession, expireIfDue, finishSignOut, me, offline, safety } from './api'
import { deviceWrite, sessionGeneration } from './copy'
import { keepDocument, keptDocuments, loadCopy } from './device'

// APP-19, APP-20, APP-22: the read-only copy the api client keeps of the answers it loaded, served only when the server
// cannot be reached, and only to the Member it was kept for. Every value here is made up.

const member = (personId: string, name: string) => ({ member: { name, email: `${name.toLowerCase()}@example.test`, role: 'full', personId, totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } })
const asha = member('p-asha', 'Asha')
const ravi = member('p-ravi', 'Ravi')
const accounts = { accounts: [{ id: 'a1', name: 'Made-up savings' }] }
const unreachable = () => Promise.reject(new TypeError('Failed to fetch'))
const pathOf = (input: RequestInfo | URL) => new URL(String(input instanceof Request ? input.url : input), 'http://almirah.example.test').pathname
let sent: string[] = []

/** A made-up server that answers these paths, and nothing else. */
const serving = (answers: Record<string, () => Response>) =>
  fakeFetch(async (input, init) => {
    sent.push(`${init?.method ?? 'GET'} ${pathOf(input)}`)
    const answer = answers[pathOf(input)]
    return answer ? answer() : Response.json({ error: 'Not found' }, { status: 404 })
  })
const signedInAs = (who: typeof asha, more: Record<string, () => Response> = {}) => serving({ '/api/me': () => Response.json(who), '/api/finance/accounts': () => Response.json(accounts), ...more })
const accountsRead = async () => (await api().api.finance.accounts.$get()).json()
const stored = async () => (await loadCopy()) ?? ''

beforeEach(async () => {
  sent = []
  await endSession()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('with the server unreachable, the last answer it gave is served, and the app is offline with when it was last updated (APP-19)', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-04T09:00:00Z') })
  signedInAs(asha)
  expect(await me()).toEqual(asha)
  expect(offline()).toBeNull()

  vi.setSystemTime(new Date('2026-03-04T12:00:00Z'))
  fakeFetch(unreachable)
  expect(await me()).toEqual(asha)
  expect(offline()).toEqual({ updated: new Date('2026-03-04T09:00:00Z').getTime() })
})

test('a read the copy does not hold still makes the app offline, with writes locked (#63 review finding 5)', async () => {
  signedInAs(asha)
  await me()
  fakeFetch(unreachable)
  await expect(api().api.finance.bills.$get({ query: {} })).rejects.toThrow()
  expect(offline()).toEqual({ updated: null })
})

test('only the server answering who is signed in ends being offline, and the screens then load afresh; another answer does not (#63 review finding 5)', async () => {
  signedInAs(asha)
  await me()
  await accountsRead()
  fakeFetch(unreachable)
  await accountsRead()
  const regained = contactsRegained()
  signedInAs(asha)
  await accountsRead()
  expect(offline()).not.toBeNull()
  await me()
  expect(offline()).toBeNull()
  expect(contactsRegained()).toBe(regained + 1)
})

test('a 404 or 5xx is passed on, never answered from the copy; a 4xx removes what was kept for that read', async () => {
  signedInAs(asha)
  await me()
  await accountsRead()
  serving({ '/api/me': () => Response.json({ error: 'Server trouble' }, { status: 500 }), '/api/finance/accounts': () => Response.json({ error: 'Not found' }, { status: 404 }) })
  expect((await api().api.finance.accounts.$get()).status).toBe(404)
  expect((await api().api.me.$get()).status).toBe(500)
  fakeFetch(unreachable)
  await expect(accountsRead()).rejects.toThrow()
  expect(await me()).toEqual(asha)
})

test('a 401 while connected erases every kept answer and every kept Document (APP-22, #63 review finding 14)', async () => {
  signedInAs(asha)
  await me()
  await accountsRead()
  await keepDocument('d1', 'application/pdf', new TextEncoder().encode('made-up bytes').buffer)
  signedInAs(asha, { '/api/finance/accounts': () => Response.json({ error: 'Not signed in' }, { status: 401 }) })
  expect((await api().api.finance.accounts.$get()).status).toBe(401)
  expect(await stored()).not.toContain('Made-up savings')
  expect(await keptDocuments()).toEqual([])
  fakeFetch(unreachable)
  await expect(me()).rejects.toThrow()
})

test('offline, a change is refused before it is sent, uploads included: nothing is answered from the copy or queued (APP-20, #63 review finding 6)', async () => {
  signedInAs(asha)
  await me()
  fakeFetch(unreachable)
  await me()
  sent = []
  serving({})
  await expect(api().api.onboarding.$patch({ json: { dismissed: true } })).rejects.toThrow(/Offline/)
  const file = { name: 'made-up.pdf', addTo: (form: FormData) => form.append('file', new Blob(['made-up']), 'made-up.pdf') }
  expect(await documentCalls.upload(file, false).catch((e: Error) => e.message)).toMatch(/Offline/)
  expect(sent).toEqual([])
})

test("an answer that is not the server's (a captive portal's page) counts as the server not reached, and never replaces the copy (#63 review finding 7)", async () => {
  signedInAs(asha)
  await me()
  serving({ '/api/me': () => new Response('<html>Sign in to the made-up hotel Wi-Fi</html>', { status: 200, headers: { 'content-type': 'text/html' } }) })
  expect(await me()).toEqual(asha)
  expect(offline()).not.toBeNull()
  fakeFetch(unreachable)
  expect(await me()).toEqual(asha)
})

test('a read whose body does not arrive in 15 seconds counts as the server not reached (#63 review finding 7)', async () => {
  signedInAs(asha)
  await me()
  vi.useFakeTimers()
  fakeFetch(async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"member":')) }), { headers: { 'content-type': 'application/json' } }))
  const read = me()
  await vi.advanceTimersByTimeAsync(15_000)
  expect(await read).toEqual(asha)
  expect(offline()).not.toBeNull()
})

test('the copy expires 7 days after the last contact by the device clock, or at once if that clock goes back (#63 review finding 8)', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-04T09:00:00Z') })
  signedInAs(asha)
  await me()
  fakeFetch(unreachable)
  vi.setSystemTime(new Date('2026-03-04T08:59:00Z'))
  await expect(me()).rejects.toThrow()

  vi.setSystemTime(new Date('2026-03-04T09:00:00Z'))
  signedInAs(asha)
  await me()
  fakeFetch(unreachable)
  vi.setSystemTime(new Date('2026-03-11T08:59:00Z'))
  expect(await me()).toEqual(asha)
  // A screen already showing the copy is taken down when it expires.
  const regained = contactsRegained()
  vi.setSystemTime(new Date('2026-03-11T09:01:00Z'))
  await expireIfDue()
  expect(contactsRegained()).toBe(regained + 1)
  await expect(me()).rejects.toThrow()
})

test('only the reads named as kept are kept: Status, Backups, Review details and Ask never are (#63 review finding 9)', async () => {
  signedInAs(asha, {
    '/api/status': () => Response.json({ jobsRunning: true }),
    '/api/backups/targets': () => Response.json({ state: 'ready', targets: [{ folder: '/made-up/folder' }] }),
    '/api/finance/review/r1': () => Response.json({ kind: 'finance.duplicate' }),
    '/api/ask/conversations': () => Response.json({ conversations: [{ id: 'c1', title: 'Made-up question' }] }),
  })
  await me()
  await api().api.status.$get()
  await api().api.backups.targets.$get()
  await api().api.finance.review[':id'].$get({ param: { id: 'r1' } })
  await api().api.ask.conversations.$get()
  expect(await stored()).not.toMatch(/jobsRunning|made-up\/folder|finance.duplicate|Made-up question/)
  fakeFetch(unreachable)
  await expect(api().api.status.$get()).rejects.toThrow()
  await expect(api().api.ask.conversations.$get()).rejects.toThrow()
})

test('when another Member is signed in, what was kept for the first is erased and never served (#63 review finding 1)', async () => {
  signedInAs(asha)
  await me()
  await accountsRead()
  signedInAs(ravi, { '/api/finance/accounts': () => Response.json({ accounts: [] }) })
  await me()
  expect(await stored()).not.toContain('Made-up savings')
  fakeFetch(unreachable)
  expect(await me()).toEqual(ravi)
  await expect(accountsRead()).rejects.toThrow()
})

test('an answer that arrives after the session ended is dropped, never kept (#63 review finding 2)', async () => {
  signedInAs(asha)
  await me()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let sent = () => {}
  const inFlight = new Promise<void>((resolve) => (sent = resolve))
  const answer = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    sent()
    await held
    return answer(input, init)
  })
  const late = accountsRead().catch(() => 'dropped')
  await inFlight
  await endSession()
  release()
  expect(await late).toBe('dropped')
  expect(await stored()).not.toContain('Made-up savings')
})

test('signing out offline erases the copy, says the session still exists on the server, and ends it there at the next contact (APP-22, #63 review finding 4)', async () => {
  signedInAs(asha)
  await me()
  await accountsRead()
  fakeFetch(unreachable)
  expect(await safety.signOut()).toMatch(/still exists on the server/)
  expect(await stored()).toBe('')
  await expect(me()).rejects.toThrow()
  signedInAs(asha, { '/api/auth/sign-out': () => Response.json({ success: true }) })
  await finishSignOut()
  expect(sent).toContain('POST /api/auth/sign-out')
  sent = []
  await finishSignOut()
  expect(sent).toEqual([])
})

test('leaving erases the copy at once, before anything else is asked (HH-27, #63 review finding 3)', async () => {
  signedInAs(asha, { '/api/members/me/leave': () => Response.json({ left: true }) })
  await me()
  await accountsRead()
  expect(await safety.leave('made-up-digest', {})).toBeNull()
  expect(await stored()).toBe('')
  fakeFetch(unreachable)
  await expect(me()).rejects.toThrow()
})

test('choosing another server erases the copy from the device, there and back (#63 review finding 14)', async () => {
  signedInAs(asha)
  await me()
  await accountsRead()
  await chooseServer({ server: 'https://other.example.test', publicKey: 'made-up-key' })
  expect(await stored()).toBe('')
  await chooseServer({ server: '', publicKey: 'made-up-key' })
  fakeFetch(unreachable)
  await expect(me()).rejects.toThrow()
})

test('signing out online erases the copy (APP-22, acceptance 5)', async () => {
  signedInAs(asha, { '/api/auth/sign-out': () => Response.json({ success: true }) })
  await me()
  await accountsRead()
  expect(await safety.signOut()).toBeNull()
  expect(await stored()).toBe('')
})

test('a device write started before the session ended is skipped, even when it is queued after the erase (#63 review finding 2)', async () => {
  signedInAs(asha)
  await me()
  const started = sessionGeneration()
  await endSession()
  await deviceWrite(started, () => keepDocument('d1', 'application/pdf', new TextEncoder().encode('made-up bytes').buffer))
  expect(await keptDocuments()).toEqual([])
})

test("a session ending in one tab erases another tab's copy, with only the word that it changed (#63 review finding 1)", async () => {
  // A second tab: the app's modules loaded again, beside this one, in the same browser.
  vi.resetModules()
  const other = await import('./api')
  const otherCopy = await import('./copy')
  signedInAs(asha)
  await other.me()
  await other.api().api.finance.accounts.$get()
  const heard = new Promise<unknown>((resolve) => {
    const listen = new BroadcastChannel('almirah-session')
    listen.onmessage = (event) => {
      listen.close()
      resolve(event.data)
    }
  })
  await safety.signOut()
  expect(await heard).toBe('changed')
  await otherCopy.written()
  fakeFetch(unreachable)
  await expect(other.api().api.finance.accounts.$get()).rejects.toThrow()
})
