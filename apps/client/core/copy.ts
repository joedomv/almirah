import { eraseCopy, loadCopy, saveCopy } from './device'

// The offline copy (APP-19 to APP-22): the last answer to each read the screens make, kept on this device for the one
// signed-in Member, and served only when the server cannot be reached. Only `api.ts` uses it, around every request.

/** How long a kept answer may be shown. Past it the device cannot vouch for what the Viewer may still see (APP-19). */
export const COPY_DAYS = 7
const MAX_AGE = COPY_DAYS * 24 * 60 * 60_000
/** A read the server has not answered in this long counts as the server not being reached. */
const TIMEOUT_MS = 15_000

/**
 * Answers never kept: sign-in, Ask (its conversations stay on the server), a leaving Member's archive, a Document's file
 * (kept apart, APP-21), and the inbox search of APP-28, which keeps nothing anywhere.
 */
const NEVER = [/^\/api\/auth\//, /^\/api\/ask(\/|$)/, /^\/api\/members\/me\/archive/, /^\/api\/documents\/[^/]+\/file$/, /^\/api\/sources\/gmail\/found$/]

type Answer = { at: number; status: number; type: string | null; body: string }
type Copy = { server: string; answers: Record<string, Answer>; recent: string[] }

let live: Copy | null = null
let loading: Promise<Copy> | null = null
// Writes to the device, one at a time and in order, so erasing is never undone by a write started before it.
let writing: Promise<void> = Promise.resolve()
// Whether the server has answered since the app started or since it was last unreachable. The first answer each time
// starts the copy afresh: an answer kept before may show what the Viewer can no longer see (an Account made Private).
let reached = false
let state: { updated: number } | null = null
let contacts = 0
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())

// Written by this module only, so its shape is checked, not each answer.
const isCopy = (value: unknown): value is Copy =>
  typeof value === 'object' && value !== null && 'server' in value && typeof value.server === 'string' && 'answers' in value && typeof value.answers === 'object' && value.answers !== null && 'recent' in value && Array.isArray(value.recent)

const parsed = (text: string | null, server: string): Copy => {
  const copy: unknown = JSON.parse(text ?? 'null')
  // A copy made for another server is never served (ADR 0007).
  return isCopy(copy) && copy.server === server ? copy : { server, answers: {}, recent: [] }
}

/** The copy for this server, read from the device once. */
async function current(server: string): Promise<Copy> {
  if (live?.server === server) return live
  const started = (loading ??= loadCopy().then((text) => parsed(text, server)))
  const copy = await started
  if (loading === started) {
    loading = null
    live = copy.server === server ? copy : { server, answers: {}, recent: [] }
  }
  return live ?? copy
}

function save(copy: Copy): void {
  if (copy !== live) return
  const text = JSON.stringify(copy)
  writing = writing.then(() => saveCopy(text)).catch(() => undefined)
}

const keyOf = (input: RequestInfo | URL): string => {
  const url = new URL(String(input instanceof Request ? input.url : input), 'http://device.invalid')
  return url.pathname + url.search
}
const keeps = (key: string) => key.startsWith('/api/') && !NEVER.some((never) => never.test(key))

const withinTimeout = (answer: Promise<Response>): Promise<Response> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TypeError('The server did not answer in time')), TIMEOUT_MS)
  })
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}

/**
 * Sends a request through the copy. A read the server answers is kept (a 4xx removes what was kept for it); a read
 * it cannot be reached for (a network failure or a timeout) is answered from the copy when it holds one. Anything else
 * the server says is passed on as it is: a 401, 403 or 5xx never falls back to the copy. A 401 erases it (APP-22).
 */
export async function throughCopy(server: string, input: RequestInfo | URL, init: RequestInit | undefined, send: () => Promise<Response>): Promise<Response> {
  const read = (init?.method ?? 'GET').toUpperCase() === 'GET'
  const key = keyOf(input)
  let res: Response
  try {
    res = await (read ? withinTimeout(send()) : send())
  } catch (unreachable) {
    const kept = read && keeps(key) ? (await current(server)).answers[key] : undefined
    if (!kept || Date.now() - kept.at > MAX_AGE) throw unreachable
    reached = false
    state = { updated: Math.min(state?.updated ?? kept.at, kept.at) }
    notify()
    return new Response(kept.body, { status: kept.status, headers: kept.type ? { 'content-type': kept.type } : {} })
  }
  const copy = await current(server)
  if (!reached) {
    reached = true
    copy.answers = {}
    if (state) {
      state = null
      contacts++
      notify()
    }
  }
  if (res.status === 401) {
    await dropCopy()
    return res
  }
  if (read && keeps(key)) {
    if (res.ok) copy.answers[key] = { at: Date.now(), status: res.status, type: res.headers.get('content-type'), body: await res.clone().text() }
    // A refusal (404, 403) says the Viewer no longer sees it; a 5xx is the server's own trouble, and says nothing of that.
    else if (res.status < 500) delete copy.answers[key]
    save(copy)
  }
  return res
}

/** The Documents most recently opened on this device, newest first, after `change` (APP-21). Kept with the copy. */
export async function recentDocuments(server: string, change: (ids: string[]) => string[] = (ids) => ids): Promise<string[]> {
  const copy = await current(server)
  copy.recent = change(copy.recent)
  save(copy)
  return copy.recent
}

/** Erases the copy from this device: on sign-out, a lost session, and another server (APP-22). */
export async function dropCopy(): Promise<void> {
  live = { server: live?.server ?? '', answers: {}, recent: [] }
  loading = null
  reached = false
  if (state) {
    state = null
    notify()
  }
  const erased = writing.then(eraseCopy)
  writing = erased.catch(() => undefined)
  await erased
}

/** Null while the server is reached; offline, the time of the oldest kept answer shown since (APP-19). */
export const offline = (): { updated: number } | null => state

/** How many times the server was reached again after being unreachable: screens load afresh on each. */
export const contactsRegained = (): number => contacts

/** Calls `listener` whenever going offline or back online. Returns the function that stops it. */
export function onOffline(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
