import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Database, Db } from '../db/open.ts'
import type { Jobs } from '../jobs/jobs.ts'
import { anyone } from '../people/roles.ts'
import { viewerOf } from '../people/viewer.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'
import type { Declaration, Visibility } from '../visibility/visibility.ts'
import { consentUrl, exchangeCode, gmail, header, refreshAccess, Rejected, textOf, type GoogleClient } from './gmail.ts'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** The secret that holds a Person's Gmail refresh token (CAP-2). Its owner is the Person's id. */
const REFRESH_TOKEN = 'gmail-refresh-token'
const LABELS = { processed: 'Almirah/Processed', failed: 'Almirah/Failed', include: 'Almirah/Include', skip: 'Almirah/Skip' }
// Gmail writes a nested label in a search with hyphens for its slashes: "Almirah/Skip" is `label:almirah-skip`.
const searchLabel = (name: string) => `label:${name.toLowerCase().replace(/[/ ]/g, '-')}`
/** The kind of a Capture no rule has read yet: the hourly job (CAP-21) takes these. */
export const UNMATCHED = 'unmatched'

type SourcesTables = Pick<Database, 'gmail_connection' | 'tracked_sender' | 'capture' | 'person'>

/** How Sources' records are seen (HH-24). `message_seen` is left undeclared: it is the fetch job's own bookkeeping. */
export const sourcesTables: Record<string, Declaration> = {
  // Every Member sees whose Gmail is connected (Manage → Sources); it is never Private.
  // Never handed to anyone else: it goes when its Member leaves (HH-27).
  gmail_connection: { owner: 'person_id', goesWithOwner: true, example: { address: 'made-up@example.test', status: 'connected', connected_at: 0 } },
  // One list for the Almirah (CAP-5), changed only by a Full Member (CAP-33).
  tracked_sender: { owner: null, example: { address: 'made-up-bank.example', area: 'finance' } },
  capture: { owner: 'person_id', private: 'private', example: { kind: UNMATCHED, source: 'gmail', raw_text: 'Made-up alert text' } },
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

/** What the fetch job is given: whose inbox, which senders (all Tracked ones and the Include label when left out), and how far back. */
interface Fetch {
  personId: string
  senders?: string[]
  after: number
}

export interface SourcesOptions {
  db: Db
  core: Core
  visibility: Visibility
  secrets: Secrets
  jobs: Jobs
  /** Google's endpoints are reached through this; tests pass a fake. */
  googleFetch: typeof fetch
  publicUrl?: string
  log: (line: string) => void
  now: () => number
}

/**
 * Sources (ADR 0005, ADR 0009): connecting Gmail, the Tracked senders, and the job that fetches and labels mail.
 * Routes read and write through `scoped(viewer)`. The fetch job acts for the Member whose inbox it reads, through that
 * Member's `scoped`, and uses the database only for its own bookkeeping: which inboxes are connected, the shared sender
 * list (which a Limited Member's inbox is searched for but they cannot see, CAP-33), and the messages it has seen.
 */
export async function sourcesRoutes({ db, core, visibility, secrets, jobs, googleFetch, publicUrl, log, now }: SourcesOptions) {
  // OAuth `state` values handed out, for ten minutes each: which Person is connecting, and where Google sends them back.
  const pending = new Map<string, { personId: string; redirectUri: string; until: number }>()
  // Access tokens live in memory only (CAP-2).
  const accessTokens = new Map<string, { token: string; until: number }>()

  const googleClient = async (): Promise<GoogleClient | undefined> => {
    const [id, secret] = await Promise.all([secrets.get('google-client-id', ALMIRAH), secrets.get('google-client-secret', ALMIRAH)])
    return id && secret ? { id, secret } : undefined
  }

  const viewerFor = async (personId: string) => viewerOf(db, await db.selectFrom('member').select(['personId', 'role']).where('personId', '=', personId).executeTakeFirstOrThrow())

  /** The mailbox of one Person, with access tokens refreshed as needed. */
  const mailbox = (personId: string) => {
    const fresh = async () => {
      const [client, refreshToken] = await Promise.all([googleClient(), secrets.get(REFRESH_TOKEN, personId)])
      if (!client) throw new Error('The Google client is not set up.')
      if (!refreshToken) throw new Rejected('There is no Gmail token.')
      const { access_token, expires_in } = await refreshAccess(googleFetch, client, refreshToken)
      // A minute early, so a token never expires mid-call.
      accessTokens.set(personId, { token: access_token, until: now() + (expires_in - 60) * 1000 })
      return access_token
    }
    const current = async () => {
      const held = accessTokens.get(personId)
      return held && held.until > now() ? held.token : fresh()
    }
    return gmail(googleFetch, { current, fresh })
  }

  /** The ids of the Almirah's labels in one mailbox, made where missing so Members can use Include and Skip. */
  const labelIds = async (box: ReturnType<typeof mailbox>) => {
    const have = new Map(((await box.labels()).labels ?? []).map((label) => [label.name, label.id]))
    for (const name of Object.values(LABELS)) if (!have.has(name)) have.set(name, (await box.createLabel(name)).id)
    const id = (name: string) => have.get(name) ?? ''
    return { processed: id(LABELS.processed), failed: id(LABELS.failed) }
  }

  /** Queues a fetch of these senders' mail since `after` for every connected inbox, or for one (CAP-7, CAP-8). */
  const backfill = async (senders: string[], after: number, personId?: string) => {
    if (senders.length === 0) return
    let connected = db.selectFrom('gmail_connection').select('person_id').where('status', '=', 'connected')
    if (personId) connected = connected.where('person_id', '=', personId)
    for (const { person_id } of await connected.execute()) await jobs.enqueue('gmail-fetch', { personId: person_id, senders, after } satisfies Fetch)
  }
  const monthsBack = (months: number) => {
    const date = new Date(now())
    date.setUTCMonth(date.getUTCMonth() - months)
    return date.getTime()
  }

  // CAP-9: every 5 minutes, each connected inbox is asked for new mail. A fetch overlaps the last by a day; handled mail is left out by its label.
  jobs.define('gmail-fetch-all', async () => {
    const connected = await db.selectFrom('gmail_connection').select(['person_id', 'connected_at', 'last_fetched_at']).where('status', '=', 'connected').execute()
    for (const c of connected) await jobs.enqueue('gmail-fetch', { personId: c.person_id, after: (c.last_fetched_at ?? c.connected_at) - DAY } satisfies Fetch)
  })
  await jobs.every('gmail-fetch-all', 5 * MINUTE)

  jobs.define<Fetch>('gmail-fetch', async ({ personId, senders, after }) => {
    const connection = await db.selectFrom('gmail_connection').select('id').where('person_id', '=', personId).where('status', '=', 'connected').executeTakeFirst()
    if (!connection) return
    const scoped = visibility.scoped<SourcesTables>(await viewerFor(personId))
    const periodic = senders === undefined
    const tracked = senders ?? (await db.selectFrom('tracked_sender').select('address').orderBy('address').execute()).map((s) => s.address)
    // CAP-10: only Tracked senders, and the Include label on a regular fetch. CAP-11: never the Skip label.
    const any = [...tracked.map((address) => `from:${address}`), ...(periodic ? [searchLabel(LABELS.include)] : [])]
    if (any.length === 0) return
    const query = `{${any.join(' ')}} -${searchLabel(LABELS.skip)} -${searchLabel(LABELS.processed)} -${searchLabel(LABELS.failed)} after:${Math.floor(after / 1000)}`
    const started = now()
    try {
      const box = mailbox(personId)
      const labels = await labelIds(box)
      for (const id of await box.search(query)) {
        const message = await box.message(id)
        // CAP-12: the Message-ID header, so the same message delivered twice is one.
        const messageId = header(message.payload, 'Message-ID') ?? `gmail:${id}`
        const seen = await db.selectFrom('message_seen').select('outcome').where('person_id', '=', personId).where('message_id', '=', messageId).executeTakeFirst()
        if (!seen) {
          const body = textOf(message.payload, 'text/plain') ?? textOf(message.payload, 'text/html')
          if (body !== undefined) {
            const heading = ['From', 'To', 'Subject', 'Date'].map((name) => `${name}: ${header(message.payload, name) ?? ''}`).join('\n')
            // CAP-14: the Person is the inbox's.
            await scoped.insert('capture', { id: newId(), kind: UNMATCHED, person_id: personId, private: 1, source: 'gmail', raw_text: `${heading}\n\n${body}`, fields: null, produced_by: null })
          }
          await db.insertInto('message_seen').values({ id: newId(), person_id: personId, message_id: messageId, outcome: body === undefined ? 'failed' : 'processed' }).execute()
        }
        // CAP-13
        const outcome = seen?.outcome ?? (await db.selectFrom('message_seen').select('outcome').where('person_id', '=', personId).where('message_id', '=', messageId).executeTakeFirstOrThrow()).outcome
        await box.label(id, labels[outcome])
      }
      if (periodic) await scoped.update('gmail_connection', connection.id, { last_fetched_at: started })
    } catch (e) {
      if (!(e instanceof Rejected)) throw e
      // CAP-4: stop, and ask the Member to connect again. Not a failed job: retrying cannot help.
      accessTokens.delete(personId)
      await scoped.update('gmail_connection', connection.id, { status: 'rejected', rejected_at: now() })
      log('A Gmail connection was refused by Google; its Member is asked to reconnect.')
    }
  })

  const redirectUriFor = (requestUrl: string) => `${publicUrl ?? new URL(requestUrl).origin}/api/sources/gmail/callback`
  const back = (outcome: 'connected' | 'failed') => `/manage/sources?gmail=${outcome}`

  return (
    new Hono<SignedIn<SourcesTables>>()
      // Each Member's connection and its state (Manage → Sources, Notifications), and what the Google setup guide needs.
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
        return c.json({ connections, clientSet: (await googleClient()) !== undefined, redirectUri: redirectUriFor(c.req.url) }, 200)
      })
      // CAP-1: where to send the Member to agree. Google sends them back to the callback below.
      .post('/gmail/connect', core.signedIn<SourcesTables>(), async (c) => {
        const client = await googleClient()
        if (!client) return c.json({ error: 'Gmail cannot be connected yet: a Full Member must first follow the Google setup guide in Manage → Sources.' }, 409)
        const state = randomBytes(16).toString('hex')
        const redirectUri = redirectUriFor(c.req.url)
        for (const [key, entry] of pending) if (entry.until < now()) pending.delete(key)
        pending.set(state, { personId: c.var.viewer.personId, redirectUri, until: now() + 10 * MINUTE })
        return c.json({ url: consentUrl(client, redirectUri, state) }, 200)
      })
      // Google's redirect. It needs no session (the iOS app opens it in a browser that has none): the one-use `state` says who is connecting.
      .get('/gmail/callback', anyone, async (c) => {
        const state = c.req.query('state') ?? ''
        const entry = pending.get(state)
        pending.delete(state)
        const code = c.req.query('code')
        const client = await googleClient()
        if (!entry || entry.until < now() || !code || !client) return c.redirect(back('failed'))
        try {
          const tokens = await exchangeCode(googleFetch, client, code, entry.redirectUri)
          if (!tokens.refresh_token) throw new Error('Google sent no refresh token.')
          accessTokens.set(entry.personId, { token: tokens.access_token, until: now() + (tokens.expires_in - 60) * 1000 })
          const { emailAddress } = await mailbox(entry.personId).profile()
          await secrets.set(REFRESH_TOKEN, entry.personId, tokens.refresh_token)
          const scoped = visibility.scoped<SourcesTables>(await viewerFor(entry.personId))
          const existing = await scoped.selectFrom('gmail_connection').select('id').where('person_id', '=', entry.personId).executeTakeFirst()
          const values = { address: emailAddress, status: 'connected' as const, connected_at: now(), rejected_at: null, last_fetched_at: now() }
          if (existing) await scoped.update('gmail_connection', existing.id, values)
          else await scoped.insert('gmail_connection', { id: newId(), person_id: entry.personId, ...values })
          // The Tracked senders' mail of the default depth (CAP-8).
          const senders = (await db.selectFrom('tracked_sender').select('address').orderBy('address').execute()).map((s) => s.address)
          await backfill(senders, monthsBack(24), entry.personId)
          return c.redirect(back('connected'))
        } catch (e) {
          log(`Connecting Gmail failed: ${e instanceof Error ? e.message : String(e)}`)
          return c.redirect(back('failed'))
        }
      })
      // CAP-3: the token goes; the Captures stay.
      .delete('/gmail', core.signedIn<SourcesTables>(), async (c) => {
        const { personId } = c.var.viewer
        await secrets.delete(REFRESH_TOKEN, personId)
        accessTokens.delete(personId)
        const mine = await c.var.scoped.selectFrom('gmail_connection').select('id').where('person_id', '=', personId).executeTakeFirst()
        if (mine) await c.var.scoped.update('gmail_connection', mine.id, { status: 'disconnected' })
        return c.body(null, 204)
      })
      .get('/senders', core.signedIn<SourcesTables>(), async (c) => {
        const rows = await c.var.scoped
          .selectFrom('tracked_sender')
          .leftJoin('person', 'person.id', 'tracked_sender.added_by')
          .select(['tracked_sender.id', 'tracked_sender.address', 'tracked_sender.area', 'tracked_sender.built_in', 'person.name'])
          .orderBy('tracked_sender.address')
          .execute()
        const senders = rows.map((row) => ({ id: row.id, address: row.address, area: row.area, addedBy: row.name, builtIn: row.built_in === 1 }))
        return c.json({ senders, builtIn: builtInSenders.filter((b) => !senders.some((s) => s.address === b.address)) }, 200)
      })
      // CAP-5, CAP-7, CAP-8, CAP-33: a Full Member tracks a sender, and its mail is fetched back to the depth chosen.
      .post(
        '/senders',
        core.signedIn<SourcesTables>('full'),
        validator('json', (body: unknown, c) => {
          const checked = checkedSender(body)
          return typeof checked === 'string' ? c.json({ error: checked }, 400) : checked
        }),
        async (c) => {
        const { address, area, months = 24 } = c.req.valid('json')
        // Tracked already: nothing to do, and nothing wrong.
        const existing = await c.var.scoped.selectFrom('tracked_sender').select('id').where('address', '=', address).executeTakeFirst()
        if (existing) return c.json({ id: existing.id }, 200)
        const id = newId()
        const builtIn = builtInSenders.some((b) => b.address === address)
        await c.var.scoped.insert('tracked_sender', { id, address, area, added_by: c.var.viewer.personId, built_in: builtIn ? 1 : 0 })
        await backfill([address], monthsBack(months))
        return c.json({ id }, 201)
      },
      )
  )
}

/** A sender to track: an address or a domain, its Area, and how many months to backfill (24 unless chosen). */
function checkedSender(body: unknown): string | { address: string; area: string; months?: number } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'Send the sender as a JSON object.'
  const { address, area, months = 24 }: Record<string, unknown> = { ...body }
  const value = typeof address === 'string' ? address.trim().toLowerCase() : ''
  const domain = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/
  const [local, at, ...rest] = value.split('@')
  const valid = at === undefined ? domain.test(value) : rest.length === 0 && /^[^\s@]+$/.test(local ?? '') && domain.test(at)
  if (!valid) return 'Give an email address, such as alerts@bank.example, or a domain, such as bank.example.'
  if (typeof area !== 'string' || !/^[a-z]+$/.test(area)) return 'Say which Area the sender belongs to, such as finance.'
  if (typeof months !== 'number' || !Number.isInteger(months) || months < 1 || months > 240) return 'The backfill depth is a whole number of months, from 1 to 240.'
  return { address: value, area, months }
}
