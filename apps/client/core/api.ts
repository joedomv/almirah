import type { AppType } from '@almirah/server'
import { hc, type InferResponseType } from 'hono/client'
import { auth, changesServer, digestOf, dropDocument, forgetSession, keepDocument, keptDocuments, leaveInvite, onDroppedFile, openedInvite, openKept, passkeysWork, pendingSignOut, pickFile, saveDownload, savedServer, saveServer, session, setPendingSignOut, SIGNED_OUT_OFFLINE } from './device'
import { deviceWrite, endSession, forgetAll, keptUsable, offline, onReached, recentDocuments, sessionGeneration, throughCopy } from './copy'
import type { ServerLink } from './sign-in/serverLink'

export { contactsRegained, endSession, expireIfDue, Offline, offline, onOffline, onSessionEnd } from './copy'

// The one place the client reaches the server (APP-3). Types come from the server's routes.
let server = ''

/** `fetch`, with this device's session, through the offline copy (APP-19). */
const withSession = async (input: RequestInfo | URL, init?: RequestInit) => {
  const { headers, credentials } = await session(server)
  // Hono hands over a Headers object, which a spread would empty: the content type would be lost.
  const merged = new Headers(init?.headers)
  for (const [name, value] of Object.entries(headers)) merged.set(name, value)
  return throughCopy(server, input, init, () => fetch(input, { ...init, credentials, headers: merged }))
}

export const api = () => hc<AppType>(server || '/', { fetch: withSession })

// The shapes the screens send and get. They live here, with the calls: a screen depends on the API, never the reverse.

/** One signed-in device, as `GET /api/devices` lists it (HH-10). */
export type Device = InferResponseType<ReturnType<typeof api>['api']['devices']['$get'], 200>['devices'][number]

/** What the first-run form sends (HH-6). */
export interface SetupFields {
  almirahName: string
  homeCurrency: string
  name: string
  email: string
  password: string
}

/** What joining from an invite sends (HH-15). */
export interface InviteFields {
  name: string
  email: string
  password: string
}

/** Null when it worked, or what went wrong, in words. */
type Outcome = Promise<string | null>

/** The server calls Manage → Devices and sign-in makes. `safety` below is the real one; its test passes stand-ins. */
export interface Safety {
  devices(): Promise<Device[]>
  revokeDevice(id: string): Outcome
  /** Null where passkeys cannot work: the iOS app, and a web page not served over HTTPS (ADR 0004). */
  passkeys: null | {
    list(): Promise<{ id: string; name: string }[]>
    add(name: string): Outcome
    remove(id: string): Outcome
  }
  startTotp(password: string): Promise<{ key: string; uri: string; backupCodes: string[] } | { problem: string }>
  confirmTotp(code: string): Outcome
  stopTotp(password: string): Outcome
  resetLink(email: string): Promise<{ link: string } | { problem: string }>
  /** Ends the session on this device; with the server unreachable, the words that say what was and was not done. */
  signOut(): Promise<string | null>
  changePassword(current: string, next: string): Outcome
  /** Saves the Member's Private records on this device (HH-28). Changes nothing on the server. */
  saveArchive(): Promise<Saved | { problem: string }>
  /** Leaves the Almirah (HH-27): `digest` is the saved archive's; `owners` gives each shared record its new Owner, null for the Almirah. */
  leave(digest: string, owners: Record<string, string | null>): Outcome
}

/** A saved archive (HH-28): its digest, and the records others can see, which need a new Owner, and who can own them. */
export interface Saved {
  digest: string
  shared: { id: string; name: string }[]
  newOwners: { id: string; name: string }[]
}

/** A refused answer's words, and whether it was refused until backups are set up (APP-26): the app then says where to go. */
export async function refusalOf(res: { json(): Promise<unknown> }): Promise<{ error: string | undefined; backups: boolean }> {
  const body = await res.json().catch(() => null)
  if (typeof body !== 'object' || body === null) return { error: undefined, backups: false }
  return { error: 'error' in body && typeof body.error === 'string' ? body.error : undefined, backups: 'needs' in body && body.needs === 'backups' }
}

/** What the server said when it refused a request: the `error` of its JSON answer, if it sent one. */
export async function refusal(res: { json(): Promise<unknown> }): Promise<string | undefined> {
  return (await refusalOf(res)).error
}

/** True when the app knows its server. */
export async function loadServer(): Promise<boolean> {
  server ||= (await savedServer()) ?? ''
  return server !== ''
}

/** Points the app at a server. The address is used only once it is saved and the old session cleared, so no request carries one to the other. */
export async function chooseServer(link: ServerLink): Promise<void> {
  await forgetAll()
  await saveServer(link)
  server = link.server
}

/** Forgets the server for this run, so the app asks for one again. Only where `changesServer`: the web is served by its server. */
export function leaveServer(): void {
  server = ''
  forgetAll().catch(() => undefined)
}

export { changesServer }

export interface Me {
  member: { name: string; email: string; role: string; personId: string; totp: boolean; /** Names of this Member's Guardians (HH-19). */ guardians: string[] }
  almirah: { name: string; homeCurrency: string }
  /** A demo Almirah, of a made-up family (review finding 1); absent from an offline copy kept before servers said. */
  demo?: boolean
}

/** Who is signed in on this device, or null. Throws when the server cannot be reached. */
export async function me(): Promise<Me | null> {
  const res = await api().api.me.$get()
  return res.ok ? await res.json() : null
}

const said = (error: { message?: string } | null): string | null => (error ? error.message || 'The server could not be reached.' : null)

/** Null when it worked, what went wrong, or `needsCode` when the Member has authenticator codes on (HH-8). */
export async function signIn(email: string, password: string): Promise<string | null | { needsCode: true }> {
  const { data, error } = await auth(server).signIn.email({ email, password })
  if (error) return error.status === 401 ? 'The email or password is not right.' : said(error)
  return data && 'twoFactorRedirect' in data && data.twoFactorRedirect ? { needsCode: true } : null
}

/** The second step of sign-in: six digits are a code from the app, anything else a backup code. */
export async function signInWithCode(code: string): Promise<string | null> {
  const twoFactor = auth(server).twoFactor
  const { error } = /^\d{6}$/.test(code) ? await twoFactor.verifyTotp({ code }) : await twoFactor.verifyBackupCode({ code })
  return error?.status === 401 ? 'That code is not right.' : said(error)
}

/** Undefined where passkeys cannot work (ADR 0004). */
export const signInWithPasskey = passkeysWork ? async () => said((await auth(server).signIn.passkey()).error) : undefined

/** What Manage → Devices and sign-in asks the server (HH-8, HH-10, HH-12). */
export const safety: Safety = {
  devices: async () => {
    const res = await api().api.devices.$get()
    if (!res.ok) throw new Error()
    return (await res.json()).devices
  },
  revokeDevice: async (id) => ((await api().api.devices[':id'].$delete({ param: { id } })).ok ? null : 'That device could not be signed out.'),
  passkeys: passkeysWork
    ? {
        list: async () => ((await auth(server).passkey.listUserPasskeys()).data ?? []).map(({ id, name }) => ({ id, name: name || 'Passkey' })),
        add: async (name) => said((await auth(server).passkey.addPasskey({ name: name || undefined })).error),
        remove: async (id) => said((await auth(server).passkey.deletePasskey({ id })).error),
      }
    : null,
  startTotp: async (password) => {
    const { data, error } = await auth(server).twoFactor.enable({ password })
    if (error || data?.method !== 'totp') return { problem: said(error) ?? 'Authenticator codes could not be turned on.' }
    return { key: new URL(data.totpURI).searchParams.get('secret') ?? '', uri: data.totpURI, backupCodes: data.backupCodes }
  },
  confirmTotp: async (code) => {
    const { error } = await auth(server).twoFactor.verifyTotp({ code })
    return error?.status === 401 ? 'That code is not right.' : said(error)
  },
  stopTotp: async (password) => said((await auth(server).twoFactor.disable({ password })).error),
  resetLink: async (email) => {
    const res = await api().api['reset-links'].$post({ json: { email } })
    const body = await res.json()
    return 'link' in body ? { link: body.link } : { problem: body.error }
  },
  // The copy goes first, so it is gone even when the server cannot be told (APP-22).
  signOut: () => endSession(async () => ((await toldServer()) ? null : SIGNED_OUT_OFFLINE)),
  changePassword: async (current, next) => {
    const { error } = await auth(server).changePassword({ currentPassword: current, newPassword: next })
    return error?.status === 400 && /password/i.test(error.message ?? '') ? 'That is not your current password, or the new one is too short.' : said(error)
  },
  saveArchive: async () => {
    const res = await api().api.members.me.archive.$get()
    if (!res.ok) return { problem: (await refusal(res)) ?? 'Your Private records could not be fetched. Try again.' }
    const { digest, shared, newOwners } = await res.json()
    // The tar file itself, only if the records still have this digest, so the file saved is the one leaving confirms.
    const name = `almirah-private-records-${new Date().toISOString().slice(0, 10)}.tar`
    const { headers } = await session(server)
    if (!(await saveDownload(`${server}/api/members/me/archive.tar?digest=${digest}`, name, headers))) return { problem: 'Your Private records were not saved. Save them before you leave.' }
    return { digest, shared, newOwners }
  },
  leave: async (digest, owners) => {
    const res = await api().api.members.me.leave.$post({ json: { digest, owners } })
    if (!res.ok) return (await refusal(res)) ?? 'Leaving failed. Try again.'
    // The login is gone: so is everything this device kept for it, before anything else is asked (#63 review finding 3).
    await endSession()
    return null
  },
}

/** One Document, as `GET /api/documents` lists it (CAP-30). */
export type DocumentItem = InferResponseType<ReturnType<typeof api>['api']['documents']['$get'], 200>['documents'][number]

/** A file the Member picked or dropped. `addTo` puts it in a form as `file`: a File on the web, a file's address in the iOS app. */
export interface Picked {
  name: string
  addTo(form: FormData): void
}

/** What Manage → Documents asks the server and the device (CAP-29, CAP-31, APP-21). Each change answers a problem in words, or null. */
export interface DocumentCalls {
  list(): Promise<{ documents: DocumentItem[]; asVisibleToYou: boolean }>
  pick(): Promise<Picked | null>
  /** Calls `take` with each file dropped on the screen until the returned function is called. */
  onDrop(take: (file: Picked) => void): () => void
  upload(file: Picked, isPrivate: boolean): Promise<string | null>
  givePassword(password: string): Promise<string | null>
  /** Opens a Document's file: from the server, else, with the server unreachable, from this device when it is kept there. */
  open(document: DocumentItem): Promise<string | null>
  /** Pins or unpins a Document for this Member, so their devices keep it (APP-21). */
  pin(document: DocumentItem, pinned: boolean): Promise<string | null>
  /** Which of these this device holds, each checked against its hash, and whether the space for them is full (APP-21). */
  kept(documents: DocumentItem[]): Promise<{ ids: Set<string>; full: boolean }>
  /** Calls `listener` whenever what this device keeps changes, until the returned function is called. */
  onKept(listener: () => void): () => void
}

/** APP-21: how many of the Documents last opened a device keeps, besides the pinned ones. */
const RECENT = 20
/** APP-21: the space pinned and recently opened Documents may take on a device, together. Pins come first. */
export const KEPT_BYTES = 200 * 1024 * 1024
const NOT_KEPT = 'This Document is not kept on this device. It opens once the server can be reached.'
const UNOPENED = 'This Document could not be opened. Try again.'
// The Documents as last listed, and whether the last plan left any out for want of space.
let listed: DocumentItem[] = []
let full = false
// The latest work on what this device keeps, for tests to wait on.
let keepWork: Promise<unknown> = Promise.resolve()
/** Resolves once the latest work on kept Documents is done. */
export const keeping = (): Promise<unknown> => keepWork
const keptListeners = new Set<() => void>()
const keptChanged = () => keptListeners.forEach((listener) => listener())

/** What this device keeps: the pinned ones, then the last opened, newest first, while they fit in `KEPT_BYTES` together. */
function plan(documents: DocumentItem[], recent: string[]): { keep: DocumentItem[]; full: boolean } {
  const byId = new Map(documents.map((document) => [document.id, document]))
  const recentOnes = recent.map((id) => byId.get(id)).filter((document) => document !== undefined && !document.pinned)
  const keep: DocumentItem[] = []
  let total = 0
  for (const document of [...documents.filter((d) => d.pinned), ...recentOnes]) {
    if (!document || total + document.size > KEPT_BYTES) continue
    keep.push(document)
    total += document.size
  }
  return { keep, full: keep.length < documents.filter((d) => d.pinned).length + recentOnes.length }
}

/** A Document's file: null when the server refuses it. Throws when the server cannot be reached. */
async function fileOf(id: string): Promise<ArrayBuffer | null> {
  const res = await withSession(`${server}/api/documents/${id}/file`)
  return res.ok ? res.arrayBuffer() : null
}

/** Whether this device holds the Document's own bytes: its file is there and its SHA-256 is the Document's (#63 review finding 11). */
const verified = async (document: DocumentItem) => (await digestOf(document.id).catch(() => null)) === document.hash

/** Keeps a file on this device, if its session is still the current one and its bytes are the Document's; else it is not kept. */
async function keepChecked(started: number, document: DocumentItem, bytes: ArrayBuffer): Promise<boolean> {
  await deviceWrite(started, () => keepDocument(document.id, document.type, bytes))
  if (await verified(document)) return true
  await deviceWrite(started, () => dropDocument(document.id))
  return false
}

/** Lets go of every kept file the plan no longer wants: first, so a fetch that fails afterwards leaves nothing behind (#63 review finding 10). */
async function keepOnly(started: number, documents: DocumentItem[]): Promise<DocumentItem[]> {
  const listedIds = new Set(documents.map((document) => document.id))
  const recent = await recentDocuments(server, (ids) => ids.filter((id) => listedIds.has(id)))
  const planned = plan(documents, recent)
  full = planned.full
  const wanted = new Set(planned.keep.map((document) => document.id))
  for (const id of await keptDocuments()) if (!wanted.has(id)) await deviceWrite(started, () => dropDocument(id))
  return planned.keep
}

/** After the server listed the Documents: drops what is no longer wanted, then fetches each pinned one not yet kept whole. */
async function keepListed(documents: DocumentItem[]): Promise<void> {
  const started = sessionGeneration()
  const keep = await keepOnly(started, documents)
  keptChanged()
  for (const document of keep) {
    if (!document.pinned || (await verified(document))) continue
    const bytes = await fileOf(document.id).catch(() => null)
    if (bytes) await keepChecked(started, document, bytes)
  }
  keptChanged()
}

/** A Document opened, by either way: it counts as the most recently opened (#63 review finding 13). */
const opened = (id: string) => recentDocuments(server, (ids) => [id, ...ids.filter((kept) => kept !== id)].slice(0, RECENT))

async function openDocument(document: DocumentItem): Promise<string | null> {
  const { id, name, type } = document
  const started = sessionGeneration()
  let bytes: ArrayBuffer | null
  try {
    bytes = await fileOf(id)
  } catch {
    // Offline: only from this Member's copy before it expires, and only a file that is the Document's own (#63 review findings 8, 11).
    if (!(await keptUsable(server)) || !(await verified(document)) || !(await openKept(id, name, type))) return NOT_KEPT
    await opened(id)
    return null
  }
  if (!bytes || !(await keepChecked(started, document, bytes))) {
    // Not the Member's to see, or not its own bytes: not kept either.
    await recentDocuments(server, (ids) => ids.filter((kept) => kept !== id))
    await deviceWrite(started, () => dropDocument(id))
    return UNOPENED
  }
  await opened(id)
  const shown = await openKept(id, name, type)
  await keepOnly(started, listed.some((d) => d.id === id) ? listed : [...listed, document])
  keptChanged()
  return shown ? null : UNOPENED
}

export const documentCalls: DocumentCalls = {
  list: async () => {
    const res = await api().api.documents.$get()
    if (!res.ok) throw new Error()
    const answer = await res.json()
    listed = answer.documents
    // Only while the server is reached does the list change what is kept: offline, the device keeps what it has.
    if (!offline()) keepWork = keepListed(answer.documents).catch(() => undefined)
    return answer
  },
  pick: pickFile,
  onDrop: onDroppedFile,
  // Sent as a form by hand: the iOS app's file part is an address, which Hono's client cannot type.
  upload: async (file, isPrivate) => {
    const form = new FormData()
    file.addTo(form)
    form.append('private', String(isPrivate))
    const res = await withSession(`${server}/api/documents`, { method: 'POST', body: form })
    return res.ok ? null : ((await refusal(res)) ?? 'The file could not be uploaded. Try again.')
  },
  givePassword: async (password) => {
    const res = await api().api.documents.passwords.$post({ json: { password } })
    return res.ok ? null : ((await refusal(res)) ?? 'The password could not be tried. Try again.')
  },
  open: (document) => {
    const work = openDocument(document)
    keepWork = work
    return work
  },
  pin: async ({ id }, pinned) => {
    const pin = api().api.documents[':id'].pin
    const res = pinned ? await pin.$put({ param: { id } }) : await pin.$delete({ param: { id } })
    return res.ok ? null : ((await refusal(res)) ?? 'That could not be saved. Try again.')
  },
  kept: async (documents) => {
    const ids = new Set<string>()
    for (const document of documents) if (await verified(document)) ids.add(document.id)
    return { ids, full }
  },
  onKept: (listener) => {
    keptListeners.add(listener)
    return () => void keptListeners.delete(listener)
  },
}

// Each time the server is reached again, what is kept is checked against a fresh list, before anything is fetched (#63 review finding 10).
onReached(() => void documentCalls.list().catch(() => undefined))

/**
 * Signs this device out on the server. True once the server has answered (any answer: a session it no longer has is
 * ended too); then the session is dropped from this device. Unreachable, the sign-out waits for the next contact (APP-22).
 */
async function toldServer(): Promise<boolean> {
  const { error } = await auth(server)
    .signOut()
    .catch((e: unknown) => ({ error: e }))
  const answered = !error || (typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number' && error.status > 0)
  await setPendingSignOut(!answered)
  if (answered) await forgetSession()
  return answered
}

/** A sign-out made offline is finished before anything else is asked: throws while the server still cannot be reached. */
export async function finishSignOut(): Promise<void> {
  if ((await pendingSignOut()) && !(await toldServer())) throw new Error('The server could not be reached.')
}

/** First run from the app (HH-6): creates the Almirah and the first Member, then signs in. */
export async function setUp(token: string, fields: SetupFields): Promise<string | null> {
  const res = await fetch(`${server}/setup`, {
    method: 'POST',
    credentials: 'omit',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token, ...fields }).toString(),
  })
  // 404: it is set up already, perhaps by this very form when its answer was lost. Either way, sign-in is next.
  if (!res.ok && res.status !== 404) return (await refusal(res)) ?? 'Setup failed. Try again.'
  return signInAfterJoining(fields.email, fields.password)
}

/**
 * Signs in a Member who was just created. Null whatever happens: the form that made them cannot be sent again,
 * so when this fails the device goes on to the sign-in screen, where it can be tried again.
 */
async function signInAfterJoining(email: string, password: string): Promise<null> {
  await signIn(email, password).catch(() => null)
  return null
}

/** Whether the server holds a demo Almirah (review finding 1); asked before sign-in too. */
export async function serverDemo(): Promise<boolean> {
  const res = await api().api.version.$get()
  return (await res.json()).demo
}

export async function serverVersion(): Promise<string> {
  const res = await api().api.version.$get()
  return (await res.json()).version
}

/** Accepts an invite (HH-15): makes this person a Member, then signs in. */
export async function acceptInvite(token: string, fields: InviteFields): Promise<string | null> {
  const res = await api().api.invites.accept.$post({ json: { token, ...fields } })
  // 403: the invite is used, perhaps by this very form when its answer was lost. If these details sign in, it was.
  if (res.status === 403 && (await signIn(fields.email, fields.password).catch(() => 'not signed in')) === null) return null
  if (!res.ok) return (await refusal(res)) ?? 'Joining failed. Try again.'
  return signInAfterJoining(fields.email, fields.password)
}

export { leaveInvite, openedInvite }

/** A backup target as Manage → Backups shows it (OPS-14, OPS-35). Its rclone configuration is never sent back. */
export type BackupTarget = { id: string; name: string; folder: string; lastSnapshotAt: number | null; lastCopyAt: number | null; failingSince: number | null; failing: boolean; checkedAt: number | null; missing: number | null }
/** Where backups stand (APP-26), whether the password is set (OPS-16), and each target. */
export type BackupStatus = { state: 'ready' | 'later' | 'none'; passwordSet: boolean; targets: BackupTarget[]; timeZone: string }

/** Manage → Backups' server calls. Each change resolves to null, or the problem in words. */
export interface BackupCalls {
  load(): Promise<BackupStatus>
  later(): Promise<string | null>
  setPassword(password: string): Promise<string | null>
  addTarget(target: { name: string; folder: string; config: string }): Promise<string | null>
  /** `later`: the last target goes with "later" chosen in the same step (final review, privacy 9). */
  removeTarget(id: string, later: boolean): Promise<string | null>
  runNow(): Promise<string | null>
}

/** Manage → Status (OPS-30, OPS-35), as the server answers it. */
export type Status = InferResponseType<ReturnType<typeof api>['api']['status']['$get'], 200>
export async function loadStatus(): Promise<Status> {
  const res = await api().api.status.$get()
  if (!res.ok) throw new Error()
  return res.json()
}

const done = async (res: { ok: boolean; json(): Promise<unknown> }, otherwise: string) => (res.ok ? null : ((await refusal(res)) ?? otherwise))
export const backupCalls: BackupCalls = {
  load: async () => {
    const res = await api().api.backups.targets.$get()
    if (!res.ok) throw new Error()
    return res.json()
  },
  later: async () => done(await api().api.backups.later.$post(), 'Could not save the choice. Try again.'),
  setPassword: async (password) => done(await api().api.backups.password.$post({ json: { password, saved: true } }), 'Could not set the password. Try again.'),
  addTarget: async (target) => done(await api().api.backups.targets.$post({ json: target }), 'Could not add the target. Try again.'),
  removeTarget: async (id, later) => done(await api().api.backups.targets[':id'].$delete({ param: { id }, query: { later: String(later) } }), 'Could not remove the target. Try again.'),
  runNow: async () => done(await api().api.backups.run.$post(), 'Could not start a backup. Try again.'),
}

/** The "Get started" card (APP-24, APP-25): each step's state, worked out by the server from the Member's records. */
export type Onboarding = { show: boolean; dismissed: boolean; steps: { key: string; title: string; href: string; state: 'to do' | 'done' | 'skipped'; detail: string }[] }
export interface OnboardingCalls {
  load(): Promise<Onboarding>
  /** Dismisses or reopens the card, or skips or un-skips one step; resolves to the card as it now stands. */
  change(patch: { dismissed?: boolean } | { skip: string } | { unskip: string }): Promise<Onboarding>
}
export const onboardingCalls: OnboardingCalls = {
  load: async () => {
    const res = await api().api.onboarding.$get()
    if (!res.ok) throw new Error()
    return res.json()
  },
  change: async (patch) => {
    const res = await api().api.onboarding.$patch({ json: patch })
    if (!res.ok) throw new Error((await refusal(res)) ?? 'Could not save that. Try again.')
    return res.json()
  },
}

/** Manage → AI models (ASK-20 to ASK-24), as the server answers it: each job's setting and any model waiting on its eval. */
export type ModelSettings = InferResponseType<ReturnType<typeof api>['api']['settings']['models']['$get'], 200>
/** This month's spend on cloud models as a Full Member sees it: whole dollars, to the end of yesterday; the cap exact (ASK-24). */
export type Usage = InferResponseType<ReturnType<typeof api>['api']['settings']['usage']['$get'], 200>
export type ModelSetting = { model: string; localOnly: boolean; fallback: string | null }
/** Manage → AI models' server calls. Each change resolves to null, or the problem in words. */
export interface ModelCalls {
  load(): Promise<ModelSettings>
  usage(): Promise<Usage>
  /** Saves a job's model; for Ask a new model is tried on the eval first, and waits to be confirmed (ASK-23). */
  save(job: string, setting: ModelSetting): Promise<string | null>
  /** Confirms or cancels the trial the Member was shown, named by its run (review finding 7). */
  confirm(job: string, run: string): Promise<string | null>
  cancel(job: string, run: string): Promise<string | null>
  setCap(usd: number): Promise<string | null>
  /** Counts a cloud model the price table does not list at the dearest rate (review finding 5). */
  priceAtDearest(model: string): Promise<string | null>
}
export const modelCalls: ModelCalls = {
  load: async () => {
    const res = await api().api.settings.models.$get()
    if (!res.ok) throw new Error()
    return res.json()
  },
  usage: async () => {
    const res = await api().api.settings.usage.$get()
    if (!res.ok) throw new Error()
    return res.json()
  },
  save: async (job, setting) => done(await api().api.settings.models[':job'].$put({ param: { job }, json: setting }), 'Could not save the model. Try again.'),
  confirm: async (job, run) => done(await api().api.settings.models[':job'].trial.$post({ param: { job }, query: { run } }), 'Could not switch to the model. Try again.'),
  cancel: async (job, run) => done(await api().api.settings.models[':job'].trial.$delete({ param: { job }, query: { run } }), 'Could not cancel. Try again.'),
  priceAtDearest: async (model) => done(await api().api.settings.prices.dearest.$post({ json: { model } }), 'Could not save that. Try again.'),
  setCap: async (usd) => done(await api().api.settings.usage.$put({ json: { capUsd: usd } }), 'Could not save the cap. Try again.'),
}
