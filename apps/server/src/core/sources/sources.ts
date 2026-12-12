import { DEMO_REFUSED } from '../demo.ts'
import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Kysely } from 'kysely'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import { MAX_FILE, Unfit, type Checked, type Documents, type DocumentTables } from '../documents/documents.ts'
import type { Database, Db } from '../db/open.ts'
import type { Models } from '../ai/models.ts'
import type { Jobs } from '../jobs/jobs.ts'
import { backupsFirst, STOPPED } from '../backups/first.ts'
import { anyone } from '../people/roles.ts'
import { viewerOf } from '../people/viewer.ts'
import { SafeError, safeMessage } from '../safe-error.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'
import type { Declaration, Viewer, Visibility } from '../visibility/visibility.ts'
import { addressOf, authenticated, isFrom, isOneTimePassword, maskedFields, UNMATCHED, UNVERIFIED, validSender, type Captures } from './capturing.ts'
import { discovery } from './discovery.ts'
import { normalised, ruleRead } from './hourly.ts'
import { attachmentsOf, consentUrl, exchangeCode, gmail, header, refreshAccess, Rejected, textOf, type GoogleClient, type Message } from './gmail.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** The secret that holds a Person's Gmail refresh token (CAP-2). Its owner is the Person's id. */
const REFRESH_TOKEN = 'gmail-refresh-token'
const LABELS = { processed: 'Almirah/Processed', failed: 'Almirah/Failed', include: 'Almirah/Include', skip: 'Almirah/Skip' }
// Gmail writes a nested label in a search with hyphens for its slashes: "Almirah/Skip" is `label:almirah-skip`.
// The search only narrows; every message is checked by its label ids before its body is downloaded (CAP-10, CAP-11).
const searchLabel = (name: string) => `label:${name.toLowerCase().replace(/[/ ]/g, '-')}`
/** How many messages one fetch job handles before it queues the rest, so other jobs run in between. */
const BATCH = 50
/** Health 4: the most one fetch spends before the rest of its messages wait behind other work, well below the runner's ten minutes. */
const BATCH_MS = 5 * MINUTE
/** How long a started consent, and a pending connection, wait for the Member. */
const WAIT = 10 * MINUTE
/** CAP-24: a sender and subject the model has read this many bodies under is flagged "needs a rule". */
const NEEDS_RULE = 5

type SourcesTables = Pick<Database, 'sender_found' | 'gmail_connection' | 'tracked_sender' | 'capture' | 'person' | 'member' | 'subject_verdict' | 'subject_seen' | 'review_item'>

/** How Sources' records are seen (HH-24). `message_seen` is left undeclared: it is the fetch job's own bookkeeping. */
export const sourcesTables: Record<string, Declaration> = {
  // Every Member sees whose Gmail is connected (Manage → Sources); it is never Private.
  // Never handed to anyone else: it goes when its Member leaves (HH-27).
  gmail_connection: { owner: 'person_id', goesWithOwner: true, example: { address: 'made-up@example.test', status: 'connected', connected_at: 0 } },
  // One list for the Almirah (CAP-5), changed only by a Full Member (CAP-33).
  tracked_sender: {
    owner: null,
    internalUse: "Every connected inbox is searched for the Tracked senders, a Limited Member's too, though they cannot see the list (CAP-33).",
    example: { address: 'made-up-bank.example', area: 'finance' },
  },
  capture: { owner: 'person_id', private: 'private', example: { kind: UNMATCHED, source: 'gmail', raw_text: 'Made-up alert text' } },
  // The verdicts (CAP-21, CAP-23): the Almirah's shared ones (`limited_to` ''), and a Limited Member's own. Read by Members
  // only through Manage → Sources, which shows each the subjects of their own inbox. The hourly job reads all of it.
  subject_verdict: {
    owner: null,
    internalUse: "The hourly job looks up every message's sender and subject, whoever's inbox it came from, a Limited Member's too (CAP-21).",
    example: { sender: 'alerts@made-up-bank.example', subject: 'debit alert for your account', verdict: 'read', decided_by: 'model' },
  },
  // Which Full Member's inbox had which shared subject: seen by that Member alone (review finding 4).
  subject_seen: { inherits: 'subject_verdict', via: 'verdict_id', heldFor: 'person_id', example: {} },
  // APP-28, health 8: the built-in senders a Full Member's own inbox has mail from, kept for them alone; it goes when they leave.
  sender_found: { owner: 'person_id', heldFor: 'person_id', goesWithOwner: true, example: { address: 'made-up-bank.example', count: 1, earliest: 0 } },
}

/** The senders the Almirah ships with (CAP-6): the v1 banks, the depositories and the registrars. Each becomes Tracked once a Full Member confirms it. */
export const builtInSenders = [
  // The banks' alerts come from their .bank.in domains (seen in real alert mail, 2026-12-06); the older domains stay for older mail.
  { name: 'HDFC Bank', address: 'hdfcbank.bank.in', area: 'finance' },
  { name: 'HDFC Bank', address: 'hdfcbank.net', area: 'finance' },
  { name: 'ICICI Bank', address: 'icici.bank.in', area: 'finance' },
  { name: 'ICICI Bank', address: 'icicibank.com', area: 'finance' },
  { name: 'IDFC FIRST Bank', address: 'idfcfirst.bank.in', area: 'finance' },
  { name: 'IDFC FIRST Bank', address: 'idfcfirstbank.com', area: 'finance' },
  { name: 'Kotak Mahindra Bank', address: 'kotak.bank.in', area: 'finance' },
  { name: 'Kotak Mahindra Bank', address: 'kotak.com', area: 'finance' },
  { name: 'CDSL', address: 'cdslindia.com', area: 'finance' },
  { name: 'NSDL', address: 'nsdl.co.in', area: 'finance' },
  { name: 'CAMS', address: 'camsonline.com', area: 'finance' },
  { name: 'KFintech', address: 'kfintech.com', area: 'finance' },
]

/**
 * What the fetch job is given: whose inbox, through which connection (a new one each time a Member connects), which
 * senders (all Tracked ones and the Include label when left out), how far back, and the message ids still to handle.
 */
interface Fetch {
  personId: string
  connectionId: string
  senders?: string[]
  after: number
  ids?: string[]
}

/** Whether a Member's history is still loading (APP-30): a fetch for chosen senders, the backfill, is still queued for them. */
/**
 * Whether a Member's history is still loading on their current connection (APP-30): a fetch for chosen senders, a
 * backfill, is queued for that connection. Only that Member's jobs are read (review finding 1).
 */
export const historyLoading = (jobs: Jobs) => async (personId: string, connectionId: string) =>
  (await jobs.queuedFor('gmail-fetch', personId)).some((job) => typeof job === 'object' && job !== null && 'connectionId' in job && job.connectionId === connectionId && 'senders' in job)

/** The connection a fetch started with is gone, or its Member has left: the work stops, and nothing is written. */
class Gone extends SafeError {}


export interface SourcesOptions {
  db: Db
  core: Core
  /** The Areas' rules, run on each message as it arrives (CAP-16). */
  capturing: Captures
  visibility: Visibility
  secrets: Secrets
  jobs: Jobs
  /** Discovery's model (ADR 0005, ADR 0006). */
  models: Models
  /** Where a message's attachments are kept (CAP-30). */
  documents: Documents
  /** Google's endpoints are reached through this; tests pass a fake. */
  googleFetch: typeof fetch
  publicUrl?: string
  log: (line: string) => void
  now: () => number
  /** Whether a Full Member has chosen a backup target or "later": no Source is connected before (APP-26). */
  backupsChosen: () => Promise<boolean>
  /** Whether this is a demo Almirah, which connects no real mailbox (review finding 1). */
  demo: () => Promise<boolean>
}

/**
 * Sources (ADR 0005, ADR 0009): connecting Gmail, the Tracked senders, and the job that fetches and labels mail.
 * Routes and jobs read and write records through a Viewer's scope: the fetch job acts as the Member whose inbox it reads.
 * The database is used directly only for the fetch job's own bookkeeping (`message_seen`) and to find active Members.
 */
export async function sourcesRoutes({ db, core, capturing, visibility, secrets, jobs, documents, models, googleFetch, publicUrl, log, now, backupsChosen, demo }: SourcesOptions) {
  // Consent started, by OAuth `state`: which Person is connecting, and where Google sends them back.
  const started = new Map<string, { personId: string; redirectUri: string; until: number }>()
  // Consent given on Google, waiting for its Member to confirm the account in the app (CAP-1). Held in memory only.
  const pending = new Map<string, { address: string; refreshToken: string; accessToken: string; expiresIn: number; until: number }>()
  // Access tokens, by connection: in memory only (CAP-2), and never used for a connection that replaced theirs.
  const accessTokens = new Map<string, { token: string; until: number }>()

  const googleClient = async (): Promise<GoogleClient | undefined> => {
    const [id, secret] = await Promise.all([secrets.get('google-client-id', ALMIRAH), secrets.get('google-client-secret', ALMIRAH)])
    return id && secret ? { id, secret } : undefined
  }

  /** The Member a Person is, unless they have left. Pass a transaction to check inside it. */
  const activeMember = (personId: string, within: Kysely<Database> = db) =>
    within.selectFrom('member').select(['personId', 'role']).where('personId', '=', personId).where('left_at', 'is', null).executeTakeFirst()

  /** The shared sender list, read under its declared internal use. */
  const trackedAddresses = async () => (await visibility.internal<SourcesTables>().selectFrom('tracked_sender').select('address').orderBy('address').execute()).map((s) => s.address)

  const pendingFor = (personId: string) => {
    const entry = pending.get(personId)
    if (entry && entry.until > now()) return entry
    pending.delete(personId)
    return undefined
  }

  /** The mailbox behind one connection, with access tokens refreshed as needed. */
  const mailbox = (connectionId: string, personId: string) => {
    const fresh = async () => {
      const [client, refreshToken] = await Promise.all([googleClient(), secrets.get(REFRESH_TOKEN, personId)])
      if (!client) throw new SafeError('The Google client is not set up.')
      if (!refreshToken) throw new Rejected('There is no Gmail token.')
      const { access_token, expires_in } = await refreshAccess(googleFetch, client, refreshToken)
      // A minute early, so a token never expires mid-call.
      accessTokens.set(connectionId, { token: access_token, until: now() + (expires_in - 60) * 1000 })
      return access_token
    }
    const current = async () => {
      const held = accessTokens.get(connectionId)
      return held && held.until > now() ? held.token : fresh()
    }
    return gmail(googleFetch, { current, fresh })
  }

  /** The ids of the Almirah's labels in one mailbox, made where missing so Members can use Include and Skip. */
  const labelIds = async (box: ReturnType<typeof mailbox>) => {
    const have = new Map(((await box.labels()).labels ?? []).map((label) => [label.name, label.id]))
    for (const name of Object.values(LABELS)) if (!have.has(name)) have.set(name, (await box.createLabel(name)).id)
    const id = (name: string) => have.get(name) ?? ''
    return { processed: id(LABELS.processed), failed: id(LABELS.failed), include: id(LABELS.include), skip: id(LABELS.skip) }
  }
  type Labels = Awaited<ReturnType<typeof labelIds>>

  /** The date `months` calendar months ago, kept in the target month: a month back from 31 March is 28 February (CAP-8). */
  const monthsBack = (months: number) => {
    const date = new Date(now())
    const day = date.getUTCDate()
    date.setUTCDate(1)
    date.setUTCMonth(date.getUTCMonth() - months)
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
    date.setUTCDate(Math.min(day, lastDay))
    return date.getTime()
  }

  /**
   * CAP-5, CAP-7, CAP-33: the Viewer (a Full Member) tracks a sender, and its mail is fetched back `months` for every
   * connected inbox, in the transaction given. A sender Tracked already is left as it is (`added` false).
   */
  const track = async (trx: Kysely<Database>, viewer: Viewer, address: string, area: string, months = 24) => {
    const write = visibility.writerIn<SourcesTables>(viewer, trx)
    const existing = await write.selectFrom('tracked_sender').select('id').where('address', '=', address).executeTakeFirst()
    if (existing) return { id: existing.id, added: false }
    const id = newId()
    const after = monthsBack(months)
    await write.insert('tracked_sender', { id, address, area, added_by: viewer.personId, built_in: builtInSenders.some((b) => b.address === address) ? 1 : 0 })
    const connected = await write.selectFrom('gmail_connection').select(['id', 'person_id']).where('status', '=', 'connected').execute()
    for (const connection of connected) await jobs.enqueue('gmail-fetch', { personId: connection.person_id, connectionId: connection.id, senders: [address], after } satisfies Fetch, trx)
    return { id, added: true }
  }

  /** The ids a search finds: Tracked senders' mail, and on a regular fetch what carries the Include label, asked for by its id. */
  const candidates = async (box: ReturnType<typeof mailbox>, tracked: string[], periodic: boolean, labels: Labels, after: number) => {
    const exclusions = `-${searchLabel(LABELS.skip)} -${searchLabel(LABELS.processed)} -${searchLabel(LABELS.failed)} after:${Math.floor(after / 1000)}`
    const ids = tracked.length ? await box.search(`{${tracked.map((address) => `from:${address}`).join(' ')}} ${exclusions}`) : []
    if (periodic) ids.push(...(await box.search(exclusions, [labels.include])))
    return [...new Set(ids)]
  }

  /** CAP-10, CAP-11: only a Tracked sender's message, or on a regular fetch one labelled Include; never one labelled Skip. */
  const allowed = (message: Message, tracked: string[], periodic: boolean, labels: Labels) => {
    const on = message.labelIds ?? []
    if (on.includes(labels.skip)) return false
    const address = addressOf(header(message.payload, 'From') ?? '')
    return tracked.some((sender) => isFrom(address, sender)) || (periodic && on.includes(labels.include))
  }

  /** Handles one message: checked by its metadata, then its body downloaded, checked again, and stored with its Message-ID in one transaction. */
  const handle = async (box: ReturnType<typeof mailbox>, id: string, job: Fetch, viewer: Viewer, tracked: string[], labels: Labels) => {
    const periodic = job.senders === undefined
    const metadata = await box.metadata(id)
    if (!allowed(metadata, tracked, periodic, labels)) return
    // CAP-12: the Message-ID header, so the same message delivered twice is one.
    const messageId = header(metadata.payload, 'Message-ID') ?? `gmail:${id}`
    const seen = await db.selectFrom('message_seen').select('outcome').where('person_id', '=', job.personId).where('message_id', '=', messageId).executeTakeFirst()
    if (seen) return void (await box.label(id, labels[seen.outcome]))
    const message = await box.message(id)
    // The Member may have labelled it Skip since.
    if (!allowed(message, tracked, periodic, labels)) return
    const text = textOf(message.payload, 'text/plain')
    const html = textOf(message.payload, 'text/html')
    // The Capture keeps the body as it came: the text part, else the HTML one.
    const body = text ?? html
    // ADR 0013, review finding 8, final review privacy 2: an email is read only when Gmail's own header says its From domain
    // sent it, whether a Tracked sender's or one the Member labelled Include.
    const from = addressOf(header(metadata.payload, 'From') ?? '')
    const results = (metadata.payload?.headers ?? []).filter((h) => h.name.toLowerCase() === 'authentication-results').map((h) => h.value)
    const verified = authenticated(results, from)
    const mail = { from: header(message.payload, 'From') ?? '', text, html }
    // CAP-16: the rules run as the message arrives, before the transaction opens, so a long mail never holds the database;
    // and before any attachment is fetched, so a rule can say its email's attachments are never fetched (review finding 10).
    // CAP-18, final review privacy 3: a one-time password is kept nowhere, whatever the sender check said.
    const read = body === undefined ? undefined : isOneTimePassword(mail) ? 'ignored' : verified ? capturing.read(mail) : undefined
    // Final review, privacy 5: stored, routed and matched with any long number cut to its last four.
    const reading = read && read !== 'ignored' ? { ...read, fields: maskedFields(read.fields) } : read
    const keepsAttachments = verified && reading !== 'ignored' && reading?.rule.attachments !== 'ignore'
    // CAP-30: each attachment becomes a Document of the inbox's Person. Downloaded first; then checked and recorded under
    // the Person's lock, so a password they give meanwhile is not missed (review finding 10).
    const attached: { bytes: Uint8Array; name: string; type: string }[] = []
    for (const attachment of keepsAttachments ? attachmentsOf(message.payload) : []) {
      if (attachment.size > MAX_FILE) continue
      const bytes = 'id' in attachment ? await box.attachment(id, attachment.id) : Buffer.from(attachment.data, 'base64url')
      attached.push({ bytes, name: attachment.name, type: attachment.type })
    }
    const outcome = await documents.exclusive(job.personId, async () => {
      const files: Checked[] = []
      for (const file of attached) {
        try {
          files.push(await documents.check(file.bytes, file.name, file.type, job.personId))
        } catch (e) {
          if (!(e instanceof Unfit)) throw e
        }
      }
      const outcome = body === undefined && !files.length ? 'failed' : 'processed'
      await db.transaction().execute(async (trx) => {
        const write = visibility.writerIn<SourcesTables>(viewer, trx)
        const live = await write.selectFrom('gmail_connection').select('id').where('id', '=', job.connectionId).where('status', '=', 'connected').executeTakeFirst()
        if (!live || !(await activeMember(job.personId, trx))) throw new Gone('The Gmail connection is gone.')
        await trx.insertInto('message_seen').values({ id: newId(), person_id: job.personId, message_id: messageId, outcome }).execute()
        // APP-30: the progress the Member is shown, counted with the message, in the same transaction.
        await trx.updateTable('gmail_connection').set((eb) => ({ handled: eb('handled', '+', 1) })).where('id', '=', job.connectionId).execute()
        // Private, like the message's Capture, until its Owner shares it.
        for (const file of files) await documents.record(visibility.writerIn<DocumentTables>(viewer, trx), file, { ownerId: job.personId, isPrivate: true, source: 'gmail' }, now())
        // CAP-18: a one-time password is seen, so it is not fetched again, and kept nowhere.
        if (body === undefined || reading === 'ignored') return
        const heading = (names: string[]) => names.map((name) => `${name}: ${header(message.payload, name) ?? ''}`).join('\n')
        // A match is routed to its Area in this same transaction.
        const captureId = newId()
        // CAP-14: the Person is the inbox's. CAP-17: the kind, the fields, and the rule that read them.
        await write.insert('capture', {
          id: captureId,
          kind: verified ? (reading?.rule.kind ?? UNMATCHED) : UNVERIFIED,
          person_id: job.personId,
          private: 1,
          source: 'gmail',
          // Final review, privacy 3: an unconfirmed mail keeps only what its Review item shows.
          raw_text: verified ? `${heading(['From', 'To', 'Subject', 'Date'])}\n\n${body}` : heading(['From', 'Subject', 'Date']),
          fields: reading ? JSON.stringify(reading.fields) : null,
          produced_by: reading ? `rule:${reading.rule.id}` : null,
          // The Include label overrides an "ignore" verdict in the hourly job (ADR 0013).
          included: periodic && (message.labelIds ?? []).includes(labels.include) ? 1 : 0,
          ...(!verified && { status: 'review' as const }),
        })
        // Review finding 8: who sent it could not be confirmed: its Member is told, once, and nothing reads it.
        if (!verified) return void (await write.insert('review_item', { id: newId(), capture_id: captureId, person_id: job.personId, kind: UNVERIFIED }))
        if (!reading) return
        const names = (await write.selectFrom('person').select('name').execute()).map((p) => p.name)
        await ruleRead(trx, addressOf(header(message.payload, 'From') ?? ''), normalised(header(message.payload, 'Subject') ?? '', names), viewer)
        const status = await reading.area.route({ id: captureId, kind: reading.rule.kind, personId: job.personId, fields: reading.fields }, visibility.writerIn(viewer, trx))
        await write.update('capture', captureId, { status })
      })
      return outcome
    })
    // CAP-13, after the commit: a label that fails to stick only means the message is found, and dropped, again.
    await box.label(id, labels[outcome])
  }

  // CAP-9: every 5 minutes, each connected inbox is asked for new mail. A fetch overlaps the last by a day; handled mail is left out by its label.
  jobs.define('gmail-fetch-all', async () => {
    // Final review, privacy 9: with nothing backed up and no "later", nothing is imported; Sources says why.
    if (!(await backupsChosen())) return
    const members = await db.selectFrom('member').select(['personId', 'role']).where('left_at', 'is', null).execute()
    for (const member of members) {
      const connection = await visibility
        .scoped<SourcesTables>(await viewerOf(db, member))
        .selectFrom('gmail_connection')
        .select(['id', 'connected_at', 'last_fetched_at'])
        .where('person_id', '=', member.personId)
        .where('status', '=', 'connected')
        .executeTakeFirst()
      if (connection) await jobs.enqueue('gmail-fetch', { personId: member.personId, connectionId: connection.id, after: (connection.last_fetched_at ?? connection.connected_at) - DAY } satisfies Fetch)
    }
  })
  await jobs.every('gmail-fetch-all', 5 * MINUTE)

  // APP-28, health 8: once a day, and when Gmail is connected, each Full Member's inbox is searched for the built-in senders
  // not yet Tracked: ids, then each hit's From and date, never a body. Kept for that Member, so opening Sources asks Gmail
  // nothing. A run stops between senders at its budget; the rest are counted next time.
  jobs.define('sender-found-all', async () => {
    const connections = await db.selectFrom('gmail_connection').innerJoin('member', 'member.personId', 'gmail_connection.person_id').select(['gmail_connection.id', 'gmail_connection.person_id']).where('gmail_connection.status', '=', 'connected').where('member.role', '=', 'full').where('member.left_at', 'is', null).execute()
    for (const connection of connections) await jobs.enqueue('sender-found', { personId: connection.person_id, connectionId: connection.id })
  })
  await jobs.every('sender-found-all', DAY)
  jobs.define<{ personId: string; connectionId: string }>('sender-found', async ({ personId, connectionId }) => {
    const member = await activeMember(personId)
    if (member?.role !== 'full') return
    const viewer = await viewerOf(db, member)
    const scoped = visibility.scoped<SourcesTables>(viewer)
    if (!(await scoped.selectFrom('gmail_connection').select('id').where('id', '=', connectionId).where('status', '=', 'connected').executeTakeFirst())) return
    const tracked = (await scoped.selectFrom('tracked_sender').select('address').execute()).map((t) => t.address)
    const box = mailbox(connectionId, personId)
    const until = now() + BATCH_MS
    const counted: { address: string; count: number; earliest: number }[] = []
    try {
      for (const sender of builtInSenders.filter((b) => !tracked.includes(b.address))) {
        if (now() >= until) break
        // The search only narrows: each hit's From is checked as the fetch job checks it, and the earliest is taken over every
        // match, whatever order Gmail lists them in (#55 review finding 7).
        const ids = await box.search(`from:${sender.address}`)
        const dates: number[] = []
        for (let i = 0; i < ids.length; i += 10) {
          const heads = await Promise.all(ids.slice(i, i + 10).map((id) => box.headers(id)))
          for (const head of heads) if (isFrom(addressOf(header(head.payload, 'From') ?? ''), sender.address)) dates.push(Number(head.internalDate))
        }
        counted.push({ address: sender.address, count: dates.length, earliest: dates.length ? dates.reduce((a, b) => Math.min(a, b)) : 0 })
      }
    } catch (e) {
      if (e instanceof Rejected) return
      throw e
    }
    await db.transaction().execute(async (trx) => {
      const write = visibility.writerIn<SourcesTables>(viewer, trx)
      for (const { address, count, earliest } of counted) {
        const had = await write.selectFrom('sender_found').select('id').where('person_id', '=', personId).where('address', '=', address).executeTakeFirst()
        if (had) await write.delete('sender_found', had.id)
        if (count) await write.insert('sender_found', { id: newId(), person_id: personId, address, count, earliest })
      }
    })
  })

  jobs.define<Fetch>('gmail-fetch', async (job) => {
    const member = await activeMember(job.personId)
    if (!member) return
    // Final review, privacy 9: nothing is imported while backups are not set up. A backfill waits, retried, and says why;
    // a regular fetch is simply skipped, as the next one overlaps it.
    if (!(await backupsChosen())) {
      if (job.senders) throw new SafeError(STOPPED)
      return
    }
    const viewer = await viewerOf(db, member)
    const scoped = visibility.scoped<SourcesTables>(viewer)
    const connection = await scoped.selectFrom('gmail_connection').select('id').where('id', '=', job.connectionId).where('status', '=', 'connected').executeTakeFirst()
    if (!connection) return
    const tracked = job.senders ?? (await trackedAddresses())
    try {
      const box = mailbox(connection.id, job.personId)
      const labels = await labelIds(box)
      const ids = job.ids ?? (await candidates(box, tracked, job.senders === undefined, labels, job.after))
      // Health 4: a batch also stops at its wall-clock budget, between messages; the rest wait behind other queued work.
      const until = now() + BATCH_MS
      let done = 0
      while (done < Math.min(BATCH, ids.length) && (done === 0 || now() < until)) await handle(box, ids[done++]!, job, viewer, tracked, labels)
      // Once for the batch, not for each message, such as Finance's questions (CAT-13).
      for (const area of capturing.areas()) if (area.settled) await visibility.scoped<unknown>(viewer).transaction((write) => area.settled!(write))
      const rest = ids.slice(done)
      if (rest.length) await jobs.enqueue('gmail-fetch', { ...job, ids: rest } satisfies Fetch)
      else if (job.senders === undefined) await scoped.update('gmail_connection', connection.id, { last_fetched_at: now() })
    } catch (e) {
      if (e instanceof Gone) return
      if (!(e instanceof Rejected)) throw e
      // CAP-4: stop, and ask the Member to connect again. Not a failed job: retrying cannot help.
      accessTokens.delete(connection.id)
      await scoped.update('gmail_connection', connection.id, { status: 'rejected', rejected_at: now() })
      log('A Gmail connection was refused by Google; its Member is asked to reconnect.')
    }
  },
  // A backfill that failed for good (OPS-32): its connection's history is not all loaded, and the card says so (APP-30).
  // Bookkeeping, like `handled`: written for the connection by id, read only through the Member's scope.
  async (job) => {
    if (job.senders) await db.updateTable('gmail_connection').set({ history_failed: 1 }).where('id', '=', job.connectionId).execute()
  })

  const originOf = (requestUrl: string) => publicUrl ?? new URL(requestUrl).origin
  const redirectUriFor = (requestUrl: string) => `${originOf(requestUrl)}/api/sources/gmail/callback`
  // Google sends people back only to an https address, or to localhost (OAuth 2.0 for web server apps, redirect URI rules).
  const googleAccepts = (origin: string) => {
    const url = new URL(origin)
    return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  }
  const back = (outcome: 'confirm' | 'failed') => `/manage/sources?gmail=${outcome}`

  // CAP-26 to CAP-28: the daily discovery job, the switch, and the answers to its suggestions.
  const discovered = await discovery({ db, core, visibility, jobs, models, capturing, mailbox, trackedAddresses, track, log, now })

  return (
    new Hono<SignedIn<SourcesTables>>()
      // Each Member's connection and its state (Manage → Sources, Notifications), the viewer's own pending account, and what the Google setup guide needs.
      .get('/gmail', core.signedIn<SourcesTables>(), async (c) => {
        const rows = await c.var.scoped
          .selectFrom('gmail_connection')
          .innerJoin('person', 'person.id', 'gmail_connection.person_id')
          .select(['gmail_connection.person_id', 'person.name', 'gmail_connection.address', 'gmail_connection.status', 'gmail_connection.connected_at', 'gmail_connection.rejected_at'])
          .orderBy('person.name')
          .execute()
        const connections = rows.map((row) => {
          // OPS-37: a refresh token refused about seven days after it was issued is the mark of a client still in Testing.
          const age = (row.rejected_at ?? 0) - row.connected_at
          return { personId: row.person_id, name: row.name, address: row.address, status: row.status, testingClient: row.status === 'rejected' && age >= 6 * DAY && age <= 8 * DAY }
        })
        const waiting = pendingFor(c.var.viewer.personId)?.address ?? null
        return c.json({ connections, stopped: (await backupsChosen()) ? null : STOPPED, pending: waiting, clientSet: (await googleClient()) !== undefined, redirectUri: redirectUriFor(c.req.url) }, 200)
      })
      // CAP-1: where to send the Member to agree. Google sends them back to the callback below.
      .post('/gmail/connect', core.signedIn<SourcesTables>(), async (c) => {
        // Review finding 1: a demo Almirah connects no real mailbox.
        if (await demo()) return c.json({ error: DEMO_REFUSED }, 409)
        if (!(await backupsChosen())) return c.json(backupsFirst, 409)
        const client = await googleClient()
        if (!client) return c.json({ error: 'Gmail cannot be connected yet: a Full Member must first follow the Google setup guide in Manage → Sources.' }, 409)
        if (!googleAccepts(originOf(c.req.url))) {
          return c.json({ error: 'Google sends people back only to an https address. Set PUBLIC_URL in .env to the https address Members reach the Almirah on, such as https://almirah.example.ts.net, and restart.' }, 409)
        }
        const state = randomBytes(16).toString('hex')
        const redirectUri = redirectUriFor(c.req.url)
        for (const [key, entry] of started) if (entry.until < now()) started.delete(key)
        started.set(state, { personId: c.var.viewer.personId, redirectUri, until: now() + WAIT })
        return c.json({ url: consentUrl(client, redirectUri, state) }, 200)
      })
      // Google's redirect. It needs no session (the iOS app opens it in a browser that has none), and it connects nothing:
      // whoever agreed on Google's screen, the account only waits until the Member named in `state` confirms it in the app (CAP-1).
      .get('/gmail/callback', anyone, async (c) => {
        const state = c.req.query('state') ?? ''
        const entry = started.get(state)
        started.delete(state)
        const code = c.req.query('code')
        const client = await googleClient()
        if (!entry || entry.until < now() || !code || !client || !(await activeMember(entry.personId))) return c.redirect(back('failed'))
        try {
          const tokens = await exchangeCode(googleFetch, client, code, entry.redirectUri)
          if (!tokens.refresh_token) throw new SafeError('Google sent no refresh token.')
          // The account's address, read with its own new token, before anything is kept.
          const candidate = gmail(googleFetch, { current: async () => tokens.access_token, fresh: async () => tokens.access_token })
          const { emailAddress } = await candidate.profile()
          pending.set(entry.personId, { address: emailAddress, refreshToken: tokens.refresh_token, accessToken: tokens.access_token, expiresIn: tokens.expires_in, until: now() + WAIT })
          return c.redirect(back('confirm'))
        } catch (e) {
          log(`Connecting Gmail failed: ${safeMessage(e)}`)
          return c.redirect(back('failed'))
        }
      })
      // CAP-1: the Member confirms the account waiting for them. Only this keeps the token and starts fetching.
      .post('/gmail/confirm', core.signedIn<SourcesTables>(), async (c) => {
        if (await demo()) return c.json({ error: DEMO_REFUSED }, 409)
        const { viewer } = c.var
        if (!(await backupsChosen())) return c.json(backupsFirst, 409)
        const waiting = pendingFor(viewer.personId)
        pending.delete(viewer.personId)
        if (!waiting) return c.json({ error: 'No Gmail account is waiting to be connected. Connect Gmail again.' }, 404)
        // Read before the transaction: SQLite has one connection, and the transaction holds it.
        const senders = await trackedAddresses()
        const id = newId()
        const old = await db.transaction().execute(async (trx) => {
          const write = visibility.writerIn<SourcesTables>(viewer, trx)
          if (!(await activeMember(viewer.personId, trx))) throw new Gone('The Member has left.')
          // A new connection each time, so work begun for the old one cannot write as the new one.
          const replaced = await write.selectFrom('gmail_connection').select('id').where('person_id', '=', viewer.personId).executeTakeFirst()
          if (replaced) await write.delete('gmail_connection', replaced.id)
          await write.insert('gmail_connection', { id, person_id: viewer.personId, address: waiting.address, status: 'connected', connected_at: now(), rejected_at: null, last_fetched_at: now() })
          await secrets.set(REFRESH_TOKEN, viewer.personId, waiting.refreshToken, trx)
          // The Tracked senders' mail of the default depth (CAP-8).
          if (senders.length) await jobs.enqueue('gmail-fetch', { personId: viewer.personId, connectionId: id, senders, after: monthsBack(24) } satisfies Fetch, trx)
          // APP-28: which built-in senders the inbox has mail from, for the Sources screen (health 8).
          if (viewer.role === 'full') await jobs.enqueue('sender-found', { personId: viewer.personId, connectionId: id }, trx)
          return replaced?.id
        })
        if (old) accessTokens.delete(old)
        accessTokens.set(id, { token: waiting.accessToken, until: now() + (waiting.expiresIn - 60) * 1000 })
        return c.json({ address: waiting.address }, 200)
      })
      // The Member did not mean that account.
      .delete('/gmail/pending', core.signedIn<SourcesTables>(), (c) => {
        pending.delete(c.var.viewer.personId)
        return c.body(null, 204)
      })
      // CAP-3: the token goes, with any consent still waiting; the Captures stay.
      .delete('/gmail', core.signedIn<SourcesTables>(), async (c) => {
        const { viewer } = c.var
        pending.delete(viewer.personId)
        const mine = await db.transaction().execute(async (trx) => {
          const write = visibility.writerIn<SourcesTables>(viewer, trx)
          await secrets.delete(REFRESH_TOKEN, viewer.personId, trx)
          const connection = await write.selectFrom('gmail_connection').select('id').where('person_id', '=', viewer.personId).executeTakeFirst()
          if (connection) await write.update('gmail_connection', connection.id, { status: 'disconnected' })
          return connection?.id
        })
        if (mine) accessTokens.delete(mine)
        return c.body(null, 204)
      })
      // APP-28: the built-in senders not yet Tracked that the Member's own inbox has mail from, for a Full Member to confirm
      // (CAP-6, CAP-33), as the `sender-found` job last worked them out (health 8): Gmail is asked nothing here.
      .get('/gmail/found', core.signedIn<SourcesTables>('full'), async (c) => {
        const { personId } = c.var.viewer
        const connection = await c.var.scoped.selectFrom('gmail_connection').select('id').where('person_id', '=', personId).where('status', '=', 'connected').executeTakeFirst()
        if (!connection) return c.json({ found: [] }, 200)
        // Read as this Full Member sees the list, not under its internal use (#55 review finding 1).
        const tracked = (await c.var.scoped.selectFrom('tracked_sender').select('address').execute()).map((s) => s.address)
        const kept = await c.var.scoped.selectFrom('sender_found').select(['address', 'count', 'earliest']).where('person_id', '=', personId).execute()
        const found = builtInSenders
          .filter((b) => !tracked.includes(b.address))
          .sort((a, b) => a.name.localeCompare(b.name) || a.address.localeCompare(b.address))
          .flatMap((sender) => kept.filter((k) => k.address === sender.address).map((k) => ({ ...sender, count: k.count, earliest: k.earliest })))
        return c.json({ found }, 200)
      })
      .get('/senders', core.signedIn<SourcesTables>(), async (c) => {
        const rows = await c.var.scoped
          .selectFrom('tracked_sender')
          .leftJoin('person', 'person.id', 'tracked_sender.added_by')
          .select(['tracked_sender.id', 'tracked_sender.address', 'tracked_sender.area', 'tracked_sender.built_in', 'person.name'])
          .orderBy('tracked_sender.address')
          .execute()
        // CAP-21, CAP-23, CAP-24: each sender's shared subjects. A Member is shown the text of those their own inbox had; the
        // rest only as a count (review finding 4). A Limited Member's own verdicts are never shown, and they see no list (CAP-33).
        const mine = new Set((await c.var.scoped.selectFrom('subject_seen').select('verdict_id').where('person_id', '=', c.var.viewer.personId).execute()).map((seen) => seen.verdict_id))
        const verdicts = await c.var.scoped.selectFrom('subject_verdict').select(['id', 'sender', 'subject', 'verdict', 'decided_by', 'extracted']).where('limited_to', '=', '').orderBy('subject').execute()
        const senders = rows.map((row) => {
          const theirs = verdicts.filter((v) => isFrom(v.sender, row.address))
          const subjects = theirs.filter((v) => mine.has(v.id)).map((v) => ({ id: v.id, subject: v.subject, verdict: v.verdict, decidedBy: v.decided_by, needsRule: v.decided_by !== 'rule' && v.extracted >= NEEDS_RULE }))
          return { id: row.id, address: row.address, area: row.area, addedBy: row.name, builtIn: row.built_in === 1, subjects, fromOthers: theirs.length - subjects.length }
        })
        return c.json({ senders, builtIn: builtInSenders.filter((b) => !senders.some((s) => s.address === b.address)) }, 200)
      })
      // A Full Member sets a subject's verdict; the model is not asked about it again (CAP-21). Mail set aside under it is read at the next run.
      .patch(
        '/verdicts/:id',
        core.signedIn<SourcesTables>('full'),
        validator('json', (body: unknown, c) => {
          const verdict = typeof body === 'object' && body !== null && 'verdict' in body ? body.verdict : undefined
          if (verdict === 'read') return { verdict: 'read' as const }
          if (verdict === 'ignore') return { verdict: 'ignore' as const }
          return c.json({ error: 'Send {"verdict": "read"} or {"verdict": "ignore"}.' }, 400)
        }),
        async (c) => {
          const id = c.req.param('id')
          // Only a subject the Member is shown, from their own inbox: another's is a count to them (review finding 4).
          const shown = await c.var.scoped.selectFrom('subject_seen').select('id').where('verdict_id', '=', id).where('person_id', '=', c.var.viewer.personId).executeTakeFirst()
          if (!shown) return c.json({ error: 'There is no subject with that id.' }, 404)
          await c.var.scoped.update('subject_verdict', id, { verdict: c.req.valid('json').verdict, decided_by: 'member' })
          return c.json({ id }, 200)
        },
      )
      // CAP-5, CAP-7, CAP-8, CAP-33: a Full Member tracks a sender, and its mail is fetched back to the depth chosen.
      .post(
        '/senders',
        core.signedIn<SourcesTables>('full'),
        validator('json', (body: unknown, c) => {
          const checked = checkedSender(body)
          return typeof checked === 'string' ? c.json({ error: checked }, 400) : checked
        }),
        async (c) => {
          const { address, area, months } = c.req.valid('json')
          // The sender and its backfill for every connected inbox, together or not at all. Tracked already: nothing wrong.
          const { id, added } = await db.transaction().execute((trx) => track(trx, c.var.viewer, address, area, months))
          return c.json({ id }, added ? 201 : 200)
        },
      )
      .route('/', discovered)
  )
}

/**
 * A sender to track: an address or a domain, its Area, and how many months to backfill (24 unless chosen).
 * Only letters, digits and `. _ + -`, so nothing in it can change the meaning of a Gmail search (CAP-10).
 */
function checkedSender(body: unknown): string | { address: string; area: string; months?: number } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'Send the sender as a JSON object.'
  const { address, area, months = 24 }: Record<string, unknown> = { ...body }
  const value = typeof address === 'string' ? address.trim().toLowerCase() : ''
  if (!validSender(value)) return 'Give an email address, such as alerts@bank.example, or a domain, such as bank.example.'
  if (typeof area !== 'string' || !/^[a-z]+$/.test(area)) return 'Say which Area the sender belongs to, such as finance.'
  if (typeof months !== 'number' || !Number.isInteger(months) || months < 1 || months > 240) return 'The backfill depth is a whole number of months, from 1 to 240.'
  return { address: value, area, months }
}
