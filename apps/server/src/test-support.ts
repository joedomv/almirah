import { serve } from '@hono/node-server'
import QRCode from 'qrcode'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import pkg from '../package.json' with { type: 'json' }
import { createApp, migrations } from './app.ts'
import { openDatabase } from './core/db/open.ts'
import { createJobs } from './core/jobs/jobs.ts'
import { createBackups } from './core/backups/backups.ts'
import { createSecrets } from './core/secrets/secrets.ts'
import { createVisibility } from './core/visibility/visibility.ts'
import { hdfcUpiDebit } from './areas/finance/parsers/hdfc-upi-debit.ts'
import { iciciCardPayment } from './areas/finance/parsers/icici-card-payment.ts'
import { viewerOf } from './core/people/viewer.ts'
import { ALMIRAH } from './core/secrets/secrets.ts'
import { addressOf, type Message } from './core/sources/capturing.ts'
import { createFakeGoogle } from './core/sources/fake-google.ts'
import { APICallError } from 'ai'
import type { FakeIndmoney } from './core/sources/fake-indmoney.ts'
import { MockLanguageModelV4 } from 'ai/test'
import { createModels, type Provider } from './core/ai/models.ts'
import { evalModel } from './eval/model-eval.ts'
import type { Outbound } from './core/outbound.ts'
import { loadSynthetic, seed as syntheticSeed } from './eval/synthetic.ts'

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

/** For tests: a server nobody has set up yet, with SETUP_PASSWORD. `publicUrl` is PUBLIC_URL, `trustedProxy` TRUSTED_PROXY. */
export async function startFresh({ now, clientDir, publicUrl, trustedProxy, googleFetch, providers, market, indmoneyFetch, indmoneyCheckMs }: { now?: () => number; clientDir?: string; publicUrl?: string; trustedProxy?: string; googleFetch?: typeof fetch; providers?: Record<string, Provider>; market?: Outbound; indmoneyFetch?: typeof fetch; indmoneyCheckMs?: number } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))
  const db = await openDatabase({ dataDir, version: pkg.version, migrations })
  const masterKey = randomBytes(32)
  const secrets = createSecrets({ db, masterKey })
  const visibility = createVisibility(db)
  const clock = { now: Date.now() }
  const time = now ?? (() => clock.now)
  // Never started: a test runs what is due with `jobs.tick()`.
  // Every line the server logs, so a test can scan them (acceptance 10 of Sources and capture).
  const logs: string[] = []
  const log = (line: string) => void logs.push(line)
  const jobs = createJobs({ db, now: time, log })
  // No real model is ever reached from a test: a cloud or Ollama request fails as if the network were down.
  const models = createModels({ db, secrets, providers, fetch: async () => Promise.reject(new Error('No network in tests.')), now: time })
  // rclone is the pinned test copy when a test has fetched it (`testRclone()`), else one that is not there: every backup fails.
  // The keys stay in memory in tests; this folder only stands where KEYS_DIR would be.
  const keysDir = mkdtempSync(join(tmpdir(), 'almirah-keys-'))
  const backups = createBackups({ db, secrets, dataDir, keysDir, masterKey, rclone: rcloneForTests ?? join(dataDir, 'no-rclone'), timeoutMs: 20_000, now: time, log })
  const app = await createApp({ db, secrets, documentsDir: join(dataDir, 'documents'), visibility, jobs, models, evaluate: evalModel, backups, clientDir, publicUrl, trustedProxy, googleFetch, indmoneyFetch: indmoneyFetch ?? (async () => Promise.reject(new TypeError('No network in tests.'))), indmoneyCheckMs, outbound: market ?? null, setupPassword: SETUP_PASSWORD, now: time, log })
  return { app, db, secrets, visibility, jobs, models, backups, dataDir, keysDir, masterKey, clock, logs }
}

/**
 * For tests: a set-up server, and `signedIn(init)`, which adds the first Member's session to a request. Its time is `clock.now`, or `now` when given.
 * With `clientDir` it also serves the built web app, and `listen()` puts it on a real port for the end-to-end test. `publicUrl` is PUBLIC_URL.
 * `googleFetch` stands in for Google: pass a `createFakeGoogle()`'s `fetch`; `market` for the market data feeds: a `createFakeMarket()`'s `get`.
 */
export async function startSignedIn(now?: () => number, clientDir?: string, publicUrl?: string, googleFetch?: typeof fetch, providers?: Record<string, Provider>, market?: Outbound, indmoneyFetch?: typeof fetch, { indmoneyCheckMs }: { indmoneyCheckMs?: number } = {}) {
  const fresh = await startFresh({ now, clientDir, publicUrl, googleFetch, providers, market, indmoneyFetch, indmoneyCheckMs })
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

/** Every AI job the server defines (ASK-20): a client test checks each has its row on Manage → AI models. */
export { JOBS } from './core/ai/models.ts'

/** A one-page PDF with made-up text, locked when asked (CAP-31). */
export { madeUpHdfcStatement } from './areas/finance/statements/hdfc-savings.ts'
export { iciciOverdraft } from './areas/finance/statements/icici-overdraft.ts'
export { inflatingPdf, madeUpPdf, type Cipher } from './core/documents/made-up-pdf.ts'

/** INDmoney's MCP and OAuth servers, faked as issue #21 recorded them: pass its `fetch` to `startSignedIn` (HLD-23). */
export { createFakeIndmoney, type FakeHolding, type FakeIndmoney } from './core/sources/fake-indmoney.ts'

/** A Member connects INDmoney as `account` on the fake: starts, signs in on INDmoney, comes back, and confirms (HLD-23). */
export async function connectIndmoney(app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }, indmoney: FakeIndmoney, as: (init?: RequestInit) => RequestInit, account: string) {
  const started = await app.request('/api/sources/indmoney/connect', as({ method: 'POST' }))
  if (started.status !== 200) throw new Error(`connect answered ${started.status}`)
  const { url }: { url: string } = await started.json()
  const { code, state } = indmoney.consent(account, url)
  // Back in the same browser, signed in as the Member who started (review finding 1).
  await app.request(`/api/sources/indmoney/callback?${new URLSearchParams({ code, state })}`, as())
  const { pending }: { pending: string | null } = await (await app.request('/api/sources/indmoney', as())).json()
  const confirmed = await app.request('/api/sources/indmoney/confirm', as(jsonInit('POST', { attempt: pending })))
  if (confirmed.status !== 200) throw new Error(`confirm answered ${confirmed.status}`)
}

/** Every market data host, faked with made-up files in each feed's layout: pass its `get` to `startSignedIn` (HLD-11). */
export { createFakeMarket, type FakeMarket } from './areas/finance/prices/fake-market.ts'

/** A fake Google (OAuth and Gmail) for tests: pass its `fetch` to `startSignedIn`. */
export { createFakeGoogle }

/** A parsing rule with its made-up fixtures, for tests that deliver a real wording as mail (CAP-20). */
export { hdfcUpiDebit, iciciCardPayment }

/** A made-up CDSL CAS, page by page, for `madeUpPdf` (HLD-8). */
export { cdslCasPages } from './areas/finance/statements/cdsl-cas.fixture.ts'

/** A JSON request's init, for `app.request`. */
export const jsonInit = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

/** A made-up model's own rates, as dear as the price table's `unlisted` (ASK-24). */
const MADE_UP_PRICE = { input: 10, output: 50 }
/** A made-up model that cannot answer: its provider says so with an error status, so the call costs nothing (review finding 4). */
const down = (message: string) => new APICallError({ message, url: 'https://made-up-model.example.test', requestBodyValues: {}, statusCode: 503 })

/**
 * A fake model, behind the AI SDK's own model interface, as the `fake:model` of a provider of that name. Asked for a verdict
 * (its prompt names a Subject) it answers `verdict`; asked to extract, `extraction` as JSON, or the text given. `prompts`
 * holds every request it was sent, whole, and `calls` the options of each; `down` makes it fail like a model that cannot be
 * reached (CAP-25); `finish` is how its replies end (`length`: cut off at the token limit).
 */
export function fakeModel({ verdict = 'read', extraction }: { verdict?: string; extraction?: unknown }, local = true) {
  const fake: {
    prompts: string[]
    calls: { maxOutputTokens?: number; abortSignal?: AbortSignal }[]
    down: boolean
    finish: 'stop' | 'length'
    extraction: unknown
    /** Runs while a request is in flight: a test changes the world under it here. */
    during?: () => Promise<unknown> | void
    provider: Provider
  } = {
    prompts: [],
    calls: [],
    down: false,
    finish: 'stop',
    /** What it answers when asked to extract; a test may change it between runs. */
    extraction,
    provider: { local, price: MADE_UP_PRICE, make: async () => ({ languageModel: () => model }) } satisfies Provider,
  }
  const model: MockLanguageModelV4 = new MockLanguageModelV4({
    doGenerate: async ({ prompt, maxOutputTokens, abortSignal }) => {
      const sent = JSON.stringify(prompt)
      fake.prompts.push(sent)
      fake.calls.push({ maxOutputTokens, abortSignal })
      await fake.during?.()
      if (fake.down) throw down('The made-up model is down.')
      const text: string = sent.includes('Subject: ') ? verdict : typeof fake.extraction === 'string' ? fake.extraction : JSON.stringify(fake.extraction)
      return { content: [{ type: 'text', text }], finishReason: { unified: fake.finish, raw: undefined }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }, warnings: [] }
    },
  })
  return fake
}

/** One turn of a scripted Ask model: an answer in words, or tool calls (each `input` sent as the model would, as JSON). */
export type AskTurn = { text: string } | { calls: { name: string; input: unknown }[] }

/**
 * A fake model for Ask (ASK-3): each step it is sent, `script` says what it replies, from the messages so far (tool results
 * included, as JSON) and the tools offered. `requests` holds every request whole, as sent, so a test can scan what left
 * the server (ASK-16). A cloud provider unless `local`.
 */
export function fakeAsker(script: (sent: { messages: string; step: number; tools: string[] }) => AskTurn | Promise<AskTurn>, local = false) {
  const fake: { requests: string[]; provider: Provider; script: typeof script; down: boolean; usage: { input: number; output: number } } = {
    requests: [],
    // Tokens each reply says it used.
    usage: { input: 1, output: 1 },
    script,
    // Fails every request as a model that cannot be reached does; the request is still recorded, as it left the server.
    down: false,
    provider: { local, price: MADE_UP_PRICE, make: async () => ({ languageModel: () => model }) },
  }
  const model: MockLanguageModelV4 = new MockLanguageModelV4({
    doGenerate: async ({ prompt, tools = [] }) => {
      const messages = JSON.stringify(prompt)
      fake.requests.push(JSON.stringify({ prompt, tools }))
      // The step of this question: each earlier step left the model's turn and the tool results after the question.
      const step = (prompt.length - 1 - prompt.findLastIndex((message) => message.role === 'user')) / 2 + 1
      if (fake.down) throw down('The made-up Ask model is down.')
      const turn = await fake.script({ messages, step, tools: tools.map((tool) => tool.name) })
      const usage = { inputTokens: { total: fake.usage.input, noCache: fake.usage.input, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: fake.usage.output, text: fake.usage.output, reasoning: 0 } }
      if ('text' in turn) return { content: [{ type: 'text', text: turn.text }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] }
      const content = turn.calls.map((call, i) => ({ type: 'tool-call' as const, toolCallId: `made-up-call-${step}-${i}`, toolName: call.name, input: JSON.stringify(call.input) }))
      return { content, finishReason: { unified: 'tool-calls', raw: undefined }, usage, warnings: [] }
    },
  })
  return fake
}

/**
 * Asha and Ravi, both Full Members; Asha's Gmail is connected and the domains of HDFC, ICICI and IDFC FIRST Bank are Tracked.
 * With `model` (a `fakeModel()`), the hourly job's model is it; with `asker` (a `fakeAsker()`), Ask's. `local` (a local
 * `fakeAsker()`) is the provider `local`, for a test to name in Ask's setting.
 */
export async function startWithAlerts({ model, asker, local }: { model?: ReturnType<typeof fakeModel>; asker?: ReturnType<typeof fakeAsker>; local?: ReturnType<typeof fakeAsker> } = {}) {
  const google = createFakeGoogle()
  const clock = { now: Date.parse('2026-12-06T10:00:00Z') }
  const s = await startSignedIn(() => clock.now, undefined, undefined, google.fetch, { ...(model && { fake: model.provider }), ...(asker && { asker: asker.provider }), ...(local && { local: local.provider }) })
  if (model) await s.models.set('parse-fallback', { model: 'fake:model', localOnly: false, fallback: null })
  if (asker) await s.models.set('ask', { model: 'asker:model', localOnly: false, fallback: null })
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
  /** An hour passes, so the hourly job runs (CAP-21), and the jobs run until nothing is due. */
  const hourly = async () => {
    clock.now += 60 * 60_000
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  return { ...s, clock, google, asRavi, connect, arrives, get, ashaPerson, raviPerson, seen, hourly }
}


/**
 * The synthetic Almirah (`eval/almirah.json`) on a fresh server whose clock stands at 10:00 on the file's `today` in the
 * Almirah's zone, with Ask's model `asker`. `as.asha`, `as.ravi` sign requests in; `persons` are their Person ids.
 */
export async function startSynthetic(asker: ReturnType<typeof fakeAsker>) {
  const s = await startFresh({ now: () => Date.parse(`${syntheticSeed.today}T04:30:00Z`), providers: { asker: asker.provider } })
  await s.models.set('ask', { model: 'asker:model', localOnly: false, fallback: null })
  const { sessions, persons } = await loadSynthetic(s, SETUP_PASSWORD)
  return { ...s, as: sessions, persons }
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

// rclone for the backup tests: RCLONE when set, else the official linux-amd64 build, fetched once and checked against
// the SHA-256 rclone publishes for it (https://downloads.rclone.org/v1.76.1/SHA256SUMS).
const RCLONE_VERSION = 'v1.76.1'
const RCLONE_ZIP_SHA256 = '76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31'
let rcloneForTests: string | undefined

/** The path of an rclone to test backups with. Servers started after this call use it. */
export async function testRclone(): Promise<string> {
  rcloneForTests ??= process.env.RCLONE || (await fetchedRclone())
  return rcloneForTests
}

async function fetchedRclone() {
  const path = join(import.meta.dirname, '../../../node_modules/.cache/almirah', `rclone-${RCLONE_VERSION}`)
  if (existsSync(path)) return path
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Set RCLONE to an rclone binary: only the linux-amd64 build is fetched for tests.')
  const zip = Buffer.from(await (await fetch(`https://downloads.rclone.org/${RCLONE_VERSION}/rclone-${RCLONE_VERSION}-linux-amd64.zip`)).arrayBuffer())
  if (createHash('sha256').update(zip).digest('hex') !== RCLONE_ZIP_SHA256) throw new Error('The rclone download does not match its published SHA-256.')
  mkdirSync(dirname(path), { recursive: true })
  const part = `${path}.${process.pid}.part`
  writeFileSync(part, unzipped(zip, `rclone-${RCLONE_VERSION}-linux-amd64/rclone`), { mode: 0o755 })
  renameSync(part, path)
  return path
}

/** One file from a zip archive, stored or deflated: enough for rclone's release. */
function unzipped(zip: Buffer, name: string): Buffer {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  let at = zip.readUInt32LE(end + 16)
  for (let i = zip.readUInt16LE(end + 10); i > 0; i--) {
    const nameLength = zip.readUInt16LE(at + 28)
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const local = zip.readUInt32LE(at + 42)
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const data = zip.subarray(start, start + zip.readUInt32LE(at + 20))
      return zip.readUInt16LE(at + 10) === 0 ? data : inflateRawSync(data)
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  throw new Error(`${name} is not in the archive.`)
}
