import { eraseCopy, loadCopy, onSessionChanged, rememberedMember, rememberMember, saveCopy, sessionChanged } from './device'

// The Offline copy (APP-19 to APP-22): the last answer to each kept read, on this device, for the one Member whose session
// this is, served only when the server cannot be reached. Only `api.ts` uses it, around every request.

/** How long after the last contact the copy may be shown (APP-19): changes made on the server reach the device by then. */
export const COPY_DAYS = 7
const MAX_AGE = COPY_DAYS * 24 * 60 * 60_000
/** A read whose whole answer has not arrived in this long counts as the server not being reached. */
const TIMEOUT_MS = 15_000
/** A Document's file is up to 25 MB (CAP-29): its whole body gets longer. */
const FILE_TIMEOUT_MS = 120_000
const FILE = /^\/api\/documents\/[^/]+\/file$/

/**
 * The reads the copy keeps: what Home, Notifications' count, Documents and the Finance screens show (#63 review finding 9).
 * Every other GET route is in `NEVER_KEPT`, and a test fails for a route on neither list.
 */
export const KEPT_READS: ReadonlySet<string> = new Set([
  '/api/me',
  '/api/review',
  '/api/onboarding',
  '/api/documents',
  '/api/finance/accounts',
  '/api/finance/transactions',
  '/api/finance/spending',
  '/api/finance/net-worth',
  '/api/finance/holdings',
  '/api/finance/bills',
  '/api/finance/categories',
  '/api/finance/payees',
])

/** The GET routes never kept, each with why. */
export const NEVER_KEPT: Readonly<Record<string, string>> = {
  '/healthz': 'not data',
  '/api/version': 'not data',
  '/setup': 'a page for the first run',
  '/reset-password': 'a page for a reset link',
  '/api/auth/*': 'sign-in itself',
  '/api/devices': 'sign-in management',
  '/api/secrets': 'secrets management',
  '/api/invites': 'People management',
  '/api/people': "People management: emails, roles and dates of birth (so Home's scope chips are not shown offline)",
  '/api/members/me/archive': "a leaving Member's archive",
  '/api/members/me/archive.tar': "a leaving Member's archive",
  '/api/sources/gmail': 'Sources management',
  '/api/sources/gmail/callback': 'Sources management',
  '/api/sources/gmail/found': 'Sources management: what a daily job found in the Member\'s own inbox, kept for them alone (APP-28)',
  '/api/sources/indmoney': 'Sources management: the Member\'s own INDmoney connection',
  '/api/sources/indmoney/callback': 'Sources management',
  '/api/finance/cross-checks': 'INDmoney\'s figures, held for the Member, and Review item details',
  '/api/sources/senders': 'Sources management',
  '/api/sources/discovery': 'Sources management',
  '/api/sources/discovered/:id': 'Sources management',
  '/api/backups/targets': 'Backups: target folders',
  '/api/status': 'Full Members only',
  '/api/finance/prices/feeds': 'Full Members only',
  '/api/finance/holdings/:id/transactions': "a Holding's Transactions, read when a Member opens them",
  '/api/ask/ai': 'Ask',
  '/api/ask/conversations': 'Ask: conversations stay on the server',
  '/api/settings/models': 'AI models: settings, changed online only',
  '/api/settings/usage': 'AI spending: worth reading only as it stands now',
  '/api/finance/accounts/proposed': 'Review: Proposed Accounts are decided online',
  '/api/finance/review/:id': 'Review item details',
  '/api/finance/review/:id/questions': 'Review item details',
  '/api/finance/investments/review/:id': 'Review item details',
  '/api/documents/:id/file': "a Document's file: kept apart, and only when pinned or recently opened (APP-21)",
}

type Answer = { at: number; status: number; body: string }
/** The copy as stored: whose it is, when the server was last reached, the kept answers, and the Documents last opened. */
type Copy = { server: string; personId: string; contact: { server: number | null; device: number }; answers: Record<string, Answer>; recent: string[] }

// Bumped each time a session ends on this device. Work started under an older one is dropped when it finishes.
let generation = 0
// The Member this device's session belongs to, as the server last said; on iOS also as the Keychain remembers it.
let member: string | null = null
let live: Copy | null = null
let loading: { generation: number; copy: Promise<Copy | null> } | null = null
// Every device write and the erase run one at a time, in order, so a write never lands after an erase it started before.
let queue: Promise<void> = Promise.resolve()
// Offline: the server was not reached, and the screens may show the copy. Only an answer to who is signed in ends it.
let shown: { updated: number | null } | null = null
// Whether the next answer to who is signed in is the first since the app started or was offline: the copy then starts afresh.
let fresh = true
let contacts = 0
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())
const reachedListeners = new Set<() => void>()
const endListeners = new Set<(notice: string | null) => void>()

/** Resolves once every device write queued so far is done. */
export const written = (): Promise<void> => queue

/** The current session's number: work started under it is dropped once a session ends (#63 review finding 2). */
export const sessionGeneration = (): number => generation

/** Runs a device write after every one queued before it, and only while the session it started in is the current one. */
export function deviceWrite(started: number, write: () => Promise<void>): Promise<void> {
  const run = queue.then(() => (started === generation ? write() : undefined))
  queue = run.catch(() => undefined)
  return run
}

function erase(): Promise<void> {
  const run = queue.then(eraseCopy)
  queue = run.catch(() => undefined)
  return run
}

// Written by this module only, so its shape is checked, not each answer.
const isCopy = (value: unknown): value is Copy =>
  typeof value === 'object' &&
  value !== null &&
  'server' in value &&
  typeof value.server === 'string' &&
  'personId' in value &&
  typeof value.personId === 'string' &&
  'contact' in value &&
  typeof value.contact === 'object' &&
  value.contact !== null &&
  'answers' in value &&
  typeof value.answers === 'object' &&
  value.answers !== null &&
  'recent' in value &&
  Array.isArray(value.recent)

/** Whether the copy may still be shown: within 7 days of the last contact, by a device clock that has not gone back (#63 review finding 8). */
const unexpired = (copy: Copy, now = Date.now()) => now >= copy.contact.device && now - copy.contact.device <= MAX_AGE

/**
 * The copy for this server and this session's Member, read from the device once. Unreadable, or kept for another server
 * or Member, it is erased and the copy starts empty (#63 review findings 1, 12). Null while no Member is known.
 */
async function current(server: string): Promise<Copy | null> {
  member ??= await rememberedMember(server).catch(() => null)
  const personId = member
  if (!personId) return null
  if (live?.server === server && live.personId === personId) return live
  if (loading?.generation !== generation) {
    const started = generation
    const read = async (): Promise<Copy | null> => {
      const stored: unknown = await loadCopy()
        .then((text) => JSON.parse(text ?? 'null'))
        .catch(() => undefined)
      if (started !== generation) return null
      const ours = isCopy(stored) && stored.server === server && stored.personId === personId
      if (stored !== null && !ours) await erase()
      return ours ? stored : { server, personId, contact: { server: null, device: Date.now() }, answers: {}, recent: [] }
    }
    loading = { generation, copy: read() }
  }
  const copy = await loading.copy
  if (copy && loading?.generation === generation && member === personId) live = copy
  return live?.personId === personId && live.server === server ? live : null
}

function save(copy: Copy, started: number): void {
  if (copy !== live) return
  const text = JSON.stringify(copy)
  void deviceWrite(started, () => saveCopy(text)).catch(() => undefined)
}

const urlOf = (input: RequestInfo | URL): URL => new URL(String(input instanceof Request ? input.url : input), 'http://device.invalid')

/** Whether an answer is the server's own: JSON, nothing (204), or a Document's file (#63 review finding 7). A captive portal's page is not. */
function fromServer(res: Response, path: string): boolean {
  if (res.status === 204) return true
  const type = res.headers.get('content-type') ?? ''
  if (type.startsWith('application/json')) return true
  return res.ok && FILE.test(path) && /^(application\/pdf|image\/png|image\/jpeg)/.test(type)
}

/** The answer, read to its end within the deadline (#63 review finding 7). */
async function whole(answer: Promise<Response>, deadline: number): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TypeError('The server did not answer in time')), deadline)
  })
  const read = answer.then(async (res) => new Response(res.status === 204 ? null : await res.arrayBuffer(), { status: res.status, statusText: res.statusText, headers: res.headers }))
  return Promise.race([read, late]).finally(() => clearTimeout(timer))
}

/** A change refused because the server cannot be reached (APP-20): never sent, never queued. */
export class Offline extends Error {
  constructor() {
    super('Offline: nothing can be changed until the server can be reached.')
  }
}

function wentOffline(updated: number | null): void {
  fresh = true
  const was = shown?.updated ?? null
  shown = { updated: was === null ? updated : updated === null ? was : Math.min(was, updated) }
  notify()
}

/**
 * Sends a request through the copy. Only the server's own whole answer counts, a read's within 15 seconds; else the server
 * counts as not reached (#63 review findings 5, 7), and a kept read is answered from the copy when it holds one. A 401
 * ends the session on this device. Offline, a change is refused before it is sent (APP-20). Work that finishes after its
 * session ended is dropped (#63 review finding 2).
 */
export async function throughCopy(server: string, input: RequestInfo | URL, init: RequestInit | undefined, send: () => Promise<Response>): Promise<Response> {
  const read = (init?.method ?? 'GET').toUpperCase() === 'GET'
  const url = urlOf(input)
  const key = url.pathname + url.search
  const started = generation
  // Only in a session: signing in or joining is never refused for an earlier failure.
  if (!read && shown && member) throw new Offline()
  let res: Response
  try {
    res = read ? await whole(send(), FILE.test(url.pathname) ? FILE_TIMEOUT_MS : TIMEOUT_MS) : await send()
    if (!fromServer(res, url.pathname)) throw new TypeError('Not an answer from the server')
  } catch (unreached) {
    if (started !== generation) throw new Error('Signed out')
    const copy = read && KEPT_READS.has(url.pathname) ? await current(server) : null
    if (copy && !unexpired(copy)) await expire()
    const answer = copy && unexpired(copy) ? copy.answers[key] : undefined
    wentOffline(answer?.at ?? null)
    if (!answer) throw unreached
    return new Response(answer.body, { status: answer.status, headers: { 'content-type': 'application/json' } })
  }
  // Before the copy is read at all, so a damaged copy never stops it (#63 review finding 12).
  if (res.status === 401) {
    await endSession()
    return res
  }
  if (started !== generation) throw new Error('Signed out')
  if (url.pathname === '/api/me') await answeredWho(server, res)
  const now = generation
  const copy = await current(server)
  if (!copy || now !== generation) return res
  copy.contact = { server: Date.parse(res.headers.get('date') ?? '') || null, device: Date.now() }
  if (read && KEPT_READS.has(url.pathname)) {
    if (res.ok) copy.answers[key] = { at: Date.now(), status: res.status, body: await res.clone().text() }
    // A refusal (404, 403) says the Viewer no longer sees it; a 5xx is the server's own trouble, and says nothing of that.
    else if (res.status < 500) delete copy.answers[key]
  }
  save(copy, now)
  return res
}

/** The server said who is signed in: the copy is bound to that Member, and the first answer after being offline starts it afresh. */
async function answeredWho(server: string, res: Response): Promise<void> {
  const body: unknown = res.ok ? await res.clone().json() : null
  const personId = typeof body === 'object' && body !== null && 'member' in body && typeof body.member === 'object' && body.member !== null && 'personId' in body.member && typeof body.member.personId === 'string' ? body.member.personId : null
  // Another Member's session: what was kept for the one before goes (#63 review finding 1).
  if (personId && member && personId !== member) await forget()
  if (personId) {
    member = personId
    void deviceWrite(generation, () => rememberMember(server, personId)).catch(() => undefined)
  }
  if (!fresh) return
  fresh = false
  const copy = await current(server)
  if (copy) copy.answers = {}
  reachedListeners.forEach((listener) => listener())
  if (shown) {
    shown = null
    contacts++
    notify()
  }
}

/** Drops the session's data on this device: what started before is dropped, and the copy and files are erased. */
async function forget(): Promise<void> {
  generation++
  member = null
  live = null
  loading = null
  fresh = true
  if (shown) {
    shown = null
    notify()
  }
  await erase()
}

/**
 * The one way a session ends on this device (#63 review finding 3): on a 401, sign-out, leaving, and a session change in
 * another tab. Everything started before is dropped, the copy and kept Documents are erased, `finish` runs (signing out
 * on the server), then the signed-in screens are taken down, with `finish`'s words to show, if any.
 */
export async function endSession(finish?: () => Promise<string | null>, { broadcast = true } = {}): Promise<string | null> {
  const signedIn = member !== null
  await forget()
  if (broadcast) sessionChanged()
  const notice = finish ? await finish() : null
  if (signedIn || notice) endListeners.forEach((listener) => listener(notice))
  return notice
}

// Another tab's session changed: this one's is not what it was (#63 review finding 1).
onSessionChanged(() => {
  endSession(undefined, { broadcast: false }).catch(() => undefined)
})

/** Erases the copy before the app is pointed at another server: no session is open, so no screen is taken down. */
export const forgetAll = (): Promise<void> => forget()

/** The copy has expired: it is erased, and screens showing it load afresh, with nothing to show (#63 review finding 8). */
async function expire(): Promise<void> {
  const started = generation
  if (live) live = { ...live, answers: {}, recent: [] }
  await erase()
  if (started !== generation) return
  contacts++
  notify()
}

/** While offline: takes the copy down once it has expired, also from a screen already showing it. */
export async function expireIfDue(): Promise<void> {
  if (shown && live && !unexpired(live)) await expire()
}

/** Whether kept Documents may be opened: the copy is this Member's and has not expired (#63 review finding 8). */
export async function keptUsable(server: string): Promise<boolean> {
  const copy = await current(server)
  return copy !== null && unexpired(copy)
}

/** The Documents most recently opened on this device, newest first, after `change` (APP-21). Kept with the copy. */
export async function recentDocuments(server: string, change: (ids: string[]) => string[] = (ids) => ids): Promise<string[]> {
  const started = generation
  const copy = await current(server)
  if (!copy || started !== generation) return []
  copy.recent = change(copy.recent)
  save(copy, started)
  return copy.recent
}

/** Null while the server is reached; offline, the time of the oldest kept answer shown since, if any (APP-19). */
export const offline = (): { updated: number | null } | null => shown

/** How many times the copy was replaced under the screens: the server reached again, or the copy expired. Screens load afresh on each. */
export const contactsRegained = (): number => contacts

/** Calls `listener` whenever going offline or back online. Returns the function that stops it. */
export function onOffline(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Calls `listener` on the first answer of who is signed in since the app started or was offline. */
export function onReached(listener: () => void): () => void {
  reachedListeners.add(listener)
  return () => void reachedListeners.delete(listener)
}

/** Calls `listener` when a session ends on this device, with words to show, if any. */
export function onSessionEnd(listener: (notice: string | null) => void): () => void {
  endListeners.add(listener)
  return () => void endListeners.delete(listener)
}
