import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Kysely } from 'kysely'
import type { Models } from '../ai/models.ts'
import { Unavailable } from '../ai/models.ts'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Database, Db } from '../db/open.ts'
import type { Jobs } from '../jobs/jobs.ts'
import { viewerOf } from '../people/viewer.ts'
import type { Declaration, Viewer, Visibility } from '../visibility/visibility.ts'
import { addressOf, isFrom, NEW_SENDER, validSender, type Captures } from './capturing.ts'
import { aboutMoney, answerOf, normalised, RUN_CALLS } from './hourly.ts'
import { Rejected, type gmail } from './gmail.ts'

// Sender discovery (CAP-26 to CAP-28, CAP-33, ADR 0005): once a day, each Full Member's new mail is read by From and Subject
// only, never a body, and a likely sender no one Tracks becomes a Review item held for that Member: Track, Ignore, Ask later.

const DAY = 24 * 60 * 60_000
/** On its first run for a connection, discovery looks this far back. */
const LOOK_BACK = 30 * DAY
/** "Ask later": the sender may be suggested again, on new mail, after this long. A model's "not likely" waits as long. */
export const LATER = 30 * DAY
/** One run reads at most this many messages' headers per inbox, a page at a time; the rest waits for the next day. */
export const SCAN = 500
const PAGE = 100
/** The subject lines kept to show the Member why a sender was suggested. */
const SAMPLES = 3

type Tables = Pick<Database, 'gmail_connection' | 'capture' | 'review_item' | 'dismissed_sender' | 'member_ai' | 'person' | 'tracked_sender'>

/** How discovery's own records are seen: each Member's, Private, so no one else sees them, and gone when they leave (CAP-28). */
export const discoveryTables: Record<string, Declaration> = {
  dismissed_sender: { owner: 'person_id', private: 'private', goesWithOwner: true, example: { address: 'offers@made-up-shop.example', until: null } },
  member_ai: { owner: 'person_id', private: 'private', goesWithOwner: true, example: { discovery: 1 } },
}

/**
 * The one mailbox a message's From headers name, lower-cased; undefined unless there is exactly one From header holding
 * exactly one address that manual Track would take (review finding 4). It is what the mail claims, not verified.
 */
export function oneMailbox(headers: readonly { name: string; value: string }[] | undefined) {
  const from = (headers ?? []).filter((h) => h.name.toLowerCase() === 'from')
  if (from.length !== 1) return undefined
  // A quoted display name may hold anything; outside it, one address, alone or in angle brackets, and no list.
  const bare = from[0]!.value.replace(/"(?:[^"\\]|\\.)*"/g, '""')
  if (/[,;]/.test(bare)) return undefined
  const angled = /^([^<>]*)<([^<>]*)>\s*$/.exec(bare)
  if (angled ? angled[1]!.includes('@') : /[<>]/.test(bare)) return undefined
  const address = (angled ? angled[2]! : bare).trim().toLowerCase()
  return address.includes('@') && validSender(address) ? address : undefined
}

/**
 * Personal mailbox services: a sender there is a person, never a finance sender to Track, so discovery never suggests one
 * nor sends its address or subjects anywhere (review finding 1). The one list of them.
 */
export const PERSONAL_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'outlook.in', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'live.in', 'msn.com',
  'yahoo.com', 'yahoo.co.in', 'yahoo.in', 'yahoo.co.uk', 'ymail.com', 'rocketmail.com', 'rediffmail.com', 'icloud.com', 'me.com',
  'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'zoho.com', 'zohomail.in', 'gmx.com', 'gmx.net', 'mail.com', 'yandex.com', 'tutanota.com',
])
const personal = (sender: string) => PERSONAL_MAIL.has(sender.slice(sender.lastIndexOf('@') + 1))

/** The keyword and domain check (ADR 0005): a subject about money, or a bank's own `.bank.in` domain. */
const likely = (sender: string, subjects: readonly string[]) => sender.endsWith('.bank.in') || subjects.some(aboutMoney)

const CLASSIFY = 'You sort the senders of a family\'s email by the address and some subject lines alone. Answer with exactly one JSON object: {"area": "finance"} if this sender likely sends payments, transactions, balances, statements, bills or investments; {"area": null} if not.'

export interface DiscoveryOptions {
  db: Db
  core: Core
  visibility: Visibility
  jobs: Jobs
  models: Models
  capturing: Captures
  /** The mailbox behind a connection, as the fetch job reaches it. */
  mailbox: (connectionId: string, personId: string) => ReturnType<typeof gmail>
  trackedAddresses: () => Promise<string[]>
  /** Tracks a sender as the Viewer, in the transaction given, with its backfill (CAP-5, CAP-7). */
  track: (trx: Kysely<Database>, viewer: Viewer, address: string, area: string) => Promise<unknown>
  log: (line: string) => void
  now: () => number
}

export async function discovery({ db, core, visibility, jobs, models, capturing, mailbox, trackedAddresses, track, log, now }: DiscoveryOptions) {
  /**
   * The senders of one inbox's new mail, with up to SAMPLES subject lines each: headers only (format=metadata), at most SCAN
   * messages, and where the scan stands kept on the connection, so a full inbox is read over several days.
   */
  const scan = async (viewer: Viewer, connection: Pick<Database['gmail_connection'], 'id' | 'connected_at' | 'discovery_after' | 'discovery_before' | 'discovery_page'>, dismissed: readonly { address: string; until: number | null }[]) => {
    const box = mailbox(connection.id, viewer.personId)
    const after = connection.discovery_after ?? Math.floor((connection.connected_at - LOOK_BACK) / 1000)
    const before = connection.discovery_before ?? Math.floor(now() / 1000)
    const senders = new Map<string, string[]>()
    let page = connection.discovery_page ?? undefined
    let read = 0
    do {
      // A fixed window, so a page token stays good from one day to the next. Mail the Member marked Skip is left alone.
      const found = await box.page(`after:${after} before:${before} -label:almirah-skip`, page, PAGE)
      for (const id of found.ids) {
        const { payload, internalDate } = await box.headers(id)
        const sender = oneMailbox(payload?.headers)
        if (!sender) continue
        // Ask later holds back what arrived before it ends, by when Gmail received it, whenever the scan reaches it (review finding 10).
        const received = Number(internalDate ?? 0)
        if (dismissed.some((d) => d.address === sender && (d.until === null || d.until > received))) continue
        const subject = payload?.headers?.find((h) => h.name.toLowerCase() === 'subject')?.value ?? ''
        const subjects = senders.get(sender) ?? []
        if (subjects.length < SAMPLES && subject && !subjects.includes(subject)) subjects.push(subject)
        senders.set(sender, subjects)
      }
      read += found.ids.length
      page = found.next
    } while (page && read < SCAN)
    const position = page ? { discovery_after: after, discovery_before: before, discovery_page: page } : { discovery_after: before, discovery_before: null, discovery_page: null }
    return { senders, position }
  }

  /**
   * What the Discovery model (ADR 0006) says of a sender, from its address and masked, normalised subjects: an Area's name,
   * null for none, or undefined when it gave no usable answer. Throws `Unavailable` when no model may be asked.
   */
  const classify = async (sender: string, subjects: readonly string[], names: readonly string[], budget: { calls: number }) => {
    const prompt = [`From: ${sender}`, ...subjects.map((subject) => `Subject line: ${normalised(subject, names)}`)].join('\n')
    const reply = await models.ask('discovery', { system: CLASSIFY, prompt }, budget)
    const area = reply.complete ? answerOf(reply.text, ['area'])?.area : undefined
    if (area === null) return { area: null, model: reply.model }
    return area && capturing.area(area) ? { area, model: reply.model } : undefined
  }

  /** One Full Member's inbox: scanned, and each likely sender no one Tracks, and they have not dismissed, suggested to them. */
  const discover = async (viewer: Viewer, tracked: readonly string[], budget: { calls: number; keywordsOnly: boolean }) => {
    const scoped = visibility.scoped<Tables>(viewer)
    const setting = await scoped.selectFrom('member_ai').select('discovery').where('person_id', '=', viewer.personId).executeTakeFirst()
    if (setting?.discovery === 0) return
    const connection = await scoped
      .selectFrom('gmail_connection')
      .select(['id', 'connected_at', 'discovery_after', 'discovery_before', 'discovery_page'])
      .where('person_id', '=', viewer.personId)
      .where('status', '=', 'connected')
      .executeTakeFirst()
    if (!connection) return
    const dismissed = await scoped.selectFrom('dismissed_sender').select(['address', 'until']).where('person_id', '=', viewer.personId).execute()
    const { senders, position } = await scan(viewer, connection, dismissed)
    const waiting = new Set(
      (await scoped.selectFrom('capture').select('fields').where('kind', '=', NEW_SENDER).where('status', '=', 'review').where('person_id', '=', viewer.personId).execute()).map(
        (c) => addressOf(String(JSON.parse(c.fields ?? '{}').address ?? '')),
      ),
    )
    const names = (await scoped.selectFrom('person').select('name').execute()).map((p) => p.name)
    for (const [sender, subjects] of senders) {
      if (personal(sender) || tracked.some((t) => isFrom(sender, t)) || waiting.has(sender)) continue
      if (!likely(sender, subjects)) continue
      // A local model, when the job has one; never a cloud one, as this is personal mail (review finding 1). Else the keyword
      // and domain check alone decides, and the Member still chooses.
      let said: Awaited<ReturnType<typeof classify>> = { area: 'finance', model: '' }
      if (!budget.keywordsOnly) {
        try {
          said = await classify(sender, subjects, names, budget)
        } catch (e) {
          if (!(e instanceof Unavailable)) throw e
          budget.keywordsOnly = true
        }
      }
      if (!said) continue
      await scoped.transaction(async (write) => {
        const old = await write.selectFrom('dismissed_sender').select('id').where('person_id', '=', viewer.personId).where('address', '=', sender).executeTakeFirst()
        if (old) await write.delete('dismissed_sender', old.id)
        if (said.area === null) return void (await write.insert('dismissed_sender', { id: newId(), person_id: viewer.personId, address: sender, until: now() + LATER }))
        const captureId = newId()
        await write.insert('capture', {
          id: captureId,
          kind: NEW_SENDER,
          person_id: viewer.personId,
          private: 1,
          source: 'gmail',
          raw_text: [`From: ${sender}`, ...subjects.map((subject) => `Subject: ${subject}`)].join('\n'),
          fields: JSON.stringify({ address: sender, area: said.area, subjects }),
          produced_by: said.model ? `model:${said.model}` : null,
          status: 'review',
        })
        await write.insert('review_item', { id: newId(), capture_id: captureId, person_id: viewer.personId, kind: NEW_SENDER })
      })
    }
    await scoped.update('gmail_connection', connection.id, position)
  }

  jobs.define('sender-discovery', async () => {
    const tracked = await trackedAddresses()
    const budget = { calls: RUN_CALLS, keywordsOnly: !(await models.local('discovery')) }
    // CAP-33: never a Limited Member's inbox.
    const members = await db.selectFrom('member').select(['personId', 'role']).where('left_at', 'is', null).where('role', '=', 'full').execute()
    for (const member of members) {
      try {
        await discover(await viewerOf(db, member), tracked, budget)
      } catch (e) {
        // The fetch job marks a refused connection; discovery tries again tomorrow.
        if (!(e instanceof Rejected)) throw e
        log('Discovery skipped an inbox Google refused.')
      }
    }
  })
  await jobs.every('sender-discovery', DAY)

  /** A suggested sender held for the Viewer: its item and what it was suggested from; undefined for anyone else's. */
  const suggestion = async (read: Pick<ReturnType<typeof visibility.scoped<Tables>>, 'selectFrom'>, id: string) => {
    const row = await read
      .selectFrom('review_item')
      .innerJoin('capture', 'capture.id', 'review_item.capture_id')
      .select(['review_item.id', 'review_item.capture_id', 'capture.fields'])
      .where('review_item.id', '=', id)
      .where('review_item.kind', '=', NEW_SENDER)
      .executeTakeFirst()
    if (!row) return undefined
    const fields: { address: string; area: string; subjects: string[] } = JSON.parse(row.fields ?? '{}')
    return { item: { id: row.id, capture_id: row.capture_id }, address: fields.address, area: fields.area, subjects: fields.subjects }
  }
  const none = 'There is no suggested sender of yours with that id.'

  return (
    new Hono<SignedIn<Tables>>()
      // CAP-28: whether discovery runs for the Viewer.
      .get('/discovery', core.signedIn<Tables>(), async (c) => {
        const setting = await c.var.scoped.selectFrom('member_ai').select('discovery').where('person_id', '=', c.var.viewer.personId).executeTakeFirst()
        // CAP-33: never on for a Limited Member, whatever they once chose (review finding 14).
        return c.json({ on: c.var.viewer.role === 'full' && setting?.discovery !== 0 }, 200)
      })
      // CAP-28, CAP-33: a Full Member turns their own discovery off or on; it never runs for a Limited Member.
      .put(
        '/discovery',
        core.signedIn<Tables>('full'),
        validator('json', (body: unknown, c) => {
          const on = typeof body === 'object' && body !== null && 'on' in body ? body.on : undefined
          return typeof on === 'boolean' ? { on } : c.json({ error: 'Send {"on": true} or {"on": false}.' }, 400)
        }),
        async (c) => {
          const discovery = c.req.valid('json').on ? 1 : 0
          const { personId } = c.var.viewer
          await c.var.scoped.transaction(async (write) => {
            const mine = await write.selectFrom('member_ai').select(['id', 'discovery']).where('person_id', '=', personId).executeTakeFirst()
            const wasOn = mine?.discovery !== 0
            if (mine) await write.update('member_ai', mine.id, { discovery })
            else await write.insert('member_ai', { id: newId(), person_id: personId, private: 1, discovery })
            // Turned on, it reads only mail from now: what came while it was off stays unread.
            const connection = await write.selectFrom('gmail_connection').select('id').where('person_id', '=', personId).executeTakeFirst()
            // Only when it was off: a repeated "on" keeps where the scan stands (review finding 12).
            if (discovery && !wasOn && connection) await write.update('gmail_connection', connection.id, { discovery_after: Math.floor(now() / 1000), discovery_before: null, discovery_page: null })
          })
          return c.json({ on: discovery === 1 }, 200)
        },
      )
      .get('/discovered/:id', core.signedIn<Tables>(), async (c) => {
        const found = await suggestion(c.var.scoped, c.req.param('id'))
        return found ? c.json({ id: found.item.id, address: found.address, area: found.area, subjects: found.subjects, canTrack: c.var.viewer.role === 'full' }, 200) : c.json({ error: none }, 404)
      })
      // CAP-27: the Member's answer. Track makes the sender known to the Almirah, so only a Full Member may (CAP-33).
      .post(
        '/discovered/:id',
        core.signedIn<Tables>(),
        validator('json', (body: unknown, c) => {
          const answer = typeof body === 'object' && body !== null && 'answer' in body ? body.answer : undefined
          return answer === 'track' || answer === 'ignore' || answer === 'later' ? { answer } : c.json({ error: 'Send {"answer": "track"}, {"answer": "ignore"} or {"answer": "later"}.' }, 400)
        }),
        async (c) => {
          const { answer } = c.req.valid('json')
          const { viewer } = c.var
          if (answer === 'track' && viewer.role !== 'full') return c.json({ error: 'Only a Full Member changes the Tracked senders.' }, 403)
          const done = await db.transaction().execute(async (trx) => {
            const write = visibility.writerIn<Tables>(viewer, trx)
            const found = await suggestion(write, c.req.param('id'))
            if (!found) return false
            if (answer === 'track') await track(trx, viewer, found.address, found.area)
            else {
              const old = await write.selectFrom('dismissed_sender').select('id').where('person_id', '=', viewer.personId).where('address', '=', found.address).executeTakeFirst()
              if (old) await write.delete('dismissed_sender', old.id)
              await write.insert('dismissed_sender', { id: newId(), person_id: viewer.personId, address: found.address, until: answer === 'later' ? now() + LATER : null })
            }
            // The suggestion goes, with the sender and subjects it held: the Tracked or dismissed sender remembers the answer (review finding 5).
            await write.delete('review_item', found.item.id)
            await write.delete('capture', found.item.capture_id)
            return true
          })
          return done ? c.body(null, 204) : c.json({ error: none }, 404)
        },
      )
  )
}
