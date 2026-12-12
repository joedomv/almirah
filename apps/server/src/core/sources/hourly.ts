import type { Kysely } from 'kysely'
import type { Models } from '../ai/models.ts'
import { Unavailable } from '../ai/models.ts'
import { newId } from '../db/id.ts'
import type { Database, Db } from '../db/open.ts'
import type { Jobs } from '../jobs/jobs.ts'
import { viewerOf } from '../people/viewer.ts'
import type { Viewer, Visibility } from '../visibility/visibility.ts'
import { addressOf, bodyOf, isFrom, maskedFields, UNMATCHED, type Captures } from './capturing.ts'

// The hourly job for mail no rule read (CAP-21 to CAP-25, ADR 0013).

const MONTH = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi
// The words after a greeting are someone's name: "Dear MEERA SAMPLE,".
const GREETED = /\b([Dd]ear|[Hh]i|[Hh]ello|M[Rr][Ss]?\.?|M[Ss]\.?)((?:\s+[A-Z][A-Za-z'-]*){1,3})/g
const escaped = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// A run of digits, X padding or stars in groups split by a space or hyphen, perhaps with a "+" or brackets: a number.
const NUMBERISH = /(?<![\w*•])\+?\(?[\dXx*•]+\)?(?:[ -]\(?[\dXx*•]+\)?)*(?![\w*•])/g

/**
 * A number in a body: an international phone number goes; an account, card or phone number (9 or more digits, or padded
 * with X or stars around at least 4) keeps only its last four digits, so the extraction can still name the Account. A
 * shorter one (a date, a reference) is kept.
 */
function numberMasked(run: string) {
  const digits = run.replace(/\D/g, '')
  if (run.startsWith('+') && digits.length >= 8) return '[phone]'
  return digits.length >= 9 || (/[Xx*•]/.test(run) && digits.length >= 4) ? `XXXX${digits.slice(-4)}` : run
}

/**
 * What is sent to a model, and nothing more (ASK-16, review finding 2): links (they may carry a token), email addresses and
 * UPI ids, IFSC codes, PANs, the word after "password", "PIN", "OTP" or "CVV", and the names of the Almirah's Persons are
 * hidden; numbers as `numberMasked` says; long mixed tokens hidden. Payee and merchant names stay (ADR 0006).
 */
export const masked = (text: string, names: readonly string[] = []) =>
  nameWords(names)
    .reduce(
      (out, word) => out.replace(wholeWord(word), '[name]'),
      text
        .replace(/https?:\/\/\S+/gi, '[link]')
        .replace(/[\w.+-]+@[\w.-]+/g, '[address]')
        .replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/gi, '[IFSC]')
        .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, '[PAN]')
        .replace(/\b(password|passcode|pin|otp|cvv)\b([^.\n]{0,40}?(?:\bis\b|:|-)\s*)\S+/gi, '$1$2[hidden]')
        .replace(/\b\d{4,8}(?=\s+is\s+(?:your|the)\s+(?:otp|one[- ]time|verification|security|login))/gi, '[hidden]'),
    )
    .replace(NUMBERISH, numberMasked)
    .replace(/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{20,}\b/gi, '[hidden]')

/** A word on its own, in any script: `\b` sees no edge before "É" (review finding 4). */
const wholeWord = (word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(word)}(?![\\p{L}\\p{N}])`, 'giu')
// An amount written in words is an amount (review finding 4).
const NUMBER_WORD = /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|lakhs?|crores?|million|billion)\b/gi
const nameWords = (names: readonly string[]) => names.flatMap((name) => name.split(/\s+/)).filter((word) => word.length > 1)

// A code issued in the mail ("Your OTP for login is 482913", "482913 is your OTP", "password: …"), or a link to sign in.
const ISSUED_CODE = /\b(?:otp|one[- ]time (?:password|passcode|code|pin)|verification code|security code|login code|passcode|password|pin)\b[^.\n]{0,40}?(?:\bis\b|:)\s*(?=[A-Za-z-]*\d)[A-Za-z0-9-]{4,}/i
const CODE_FIRST = /\b\d{4,8}\s+is\s+(?:your|the)\s+(?:otp|one[- ]time|verification|security|login)/i
const SIGN_IN_LINK = /https?:\/\/\S*(?:log-?in|sign-?in|signon|reset|verify|verification|auth|token|session|magic)/i

/** A body that holds a one-time code, a password or a sign-in link: never sent to a model that may be in the cloud (review finding 2). */
export const holdsSecret = (text: string) => ISSUED_CODE.test(text) || CODE_FIRST.test(text) || SIGN_IN_LINK.test(text)

/**
 * CAP-23: a subject as the verdict table keys it. Masked first, then the Almirah's Persons' names and greeted names, month
 * names and every run of digits become placeholders, so "Statement for November-2026" and "…October-2026" share one verdict.
 */
export function normalised(subject: string, names: readonly string[]) {
  const named = nameWords(names).reduce((text, word) => text.replace(wholeWord(word), '<name>'), masked(subject))
  return named
    .replace(GREETED, (_, greeting: string, greeted: string) => greeting + greeted.replace(/[A-Za-z'-]+/g, '<name>'))
    .replace(MONTH, '<month>')
    .replace(NUMBER_WORD, '#')
    .replace(/\d+/g, '#')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

// A subject worth a model's verdict names money moving, an account or a bill; a sale or a newsletter is not.
const MONEY = /(?:\b(?:debit|credit|spent|paid|pay|payment|transaction|txn|transfer|withdraw|deposit|refund|upi|neft|imps|rtgs|nach|mandate|autopay|emi|bill|due|statement|balance|account|a\/c|card|rs|inr|received|sent)|₹)/i
const MARKETING = /\b(?:offer|offers|sale|discount|newsletter|webinar|pre-?approved|win|survey|congratulations|exclusive|invit\w*|upgrade)\b/i

/** The keyword check: a subject about money, not marketing. Discovery (CAP-26) uses it too. */
export const aboutMoney = (subject: string) => MONEY.test(subject) && !MARKETING.test(subject)

/** Step 2 of CAP-21, in plain code: from a Tracked sender (or labelled Include), and a subject about money, not marketing. */
export const worthAsking = (sender: string, subject: string, tracked: readonly string[], included: boolean) =>
  (included || tracked.some((address) => isFrom(sender, address))) && aboutMoney(subject)

/** A Capture's raw text, as the fetch job wrote it: the From, To, Subject and Date lines, a blank line, then the body. */
function mailOf(raw: string) {
  const split = raw.indexOf('\n\n')
  const heading = raw.slice(0, split < 0 ? raw.length : split)
  const line = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(heading)?.[1] ?? ''
  const body = split < 0 ? '' : raw.slice(split + 2)
  // The body as it came: an HTML one is read as its words, as the rules read it.
  return { from: line('From'), subject: line('Subject'), date: Date.parse(line('Date')), text: bodyOf(/<[a-z!]/i.test(body) ? { from: '', html: body } : { from: '', text: body }) }
}

/**
 * A model's answer as exactly one JSON object (a Markdown code fence around it allowed) whose fields are all among `keys`,
 * each a string of at most 200 characters or null; anything else is no answer (review finding 9). What the values say is
 * checked by the Area (CAP-22).
 */
export function answerOf(text: string, keys: readonly string[]): Record<string, string | null> | undefined {
  const trimmed = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, '$1')
  if (trimmed.length > 4000 || !trimmed.startsWith('{')) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const answer: Record<string, string | null> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (!keys.includes(key) || (value !== null && (typeof value !== 'string' || value.length > 200))) return undefined
    answer[key] = value
  }
  return answer
}

const VERDICT = 'You sort the email a family receives from banks and other financial senders, by its sender and subject alone. Answer with one word: "read" if such an email may report a payment, a transaction, a balance, a statement or a bill; "ignore" if not.'

type Tables = Pick<Database, 'capture' | 'person' | 'tracked_sender' | 'subject_verdict' | 'review_item'>

export interface HourlyOptions {
  db: Db
  visibility: Visibility
  capturing: Captures
  models: Models
  jobs: Jobs
  log: (line: string) => void
  now: () => number
}

/** One run's bounds (review finding 10): its model calls, its length, and how many Captures it reads at a time. */
export const RUN_CALLS = 50
export const RUN_MS = 10 * 60_000
const PAGE = 20
/** How long a Capture stays taken by one run: past the run's own end, so two runs never read it at once (review finding 11). */
const CLAIM_MS = 15 * 60_000

/** A run has done what it may: the rest waits for the next one. */
class RunOver extends Error {}

/**
 * The hourly job (CAP-21 to CAP-25, ADR 0013) for the Captures no rule read. For each, in this order: the verdict table, by
 * sender and normalised subject; for a subject it has no verdict for, the keyword and domain check, then the model, which
 * sees From and Subject only; then, for "read", the model's extraction from the masked body, which becomes the Capture's
 * fields only through the Area's checks in code, and is placed and merged by the Area's `route` as a rule's Capture is.
 * A Capture is read as its Member, through `scoped(viewer)`. The verdict table is the job's own to write.
 * A run makes at most RUN_CALLS model calls and stops after RUN_MS; if the model is unavailable, the run ends. Either way
 * every Capture still waiting waits for the next run (CAP-25). A Capture is taken (claimed) before the model is asked about
 * it, and placed only if it is still taken, still waiting and its verdict still says "read" (review finding 11).
 */
export async function hourlyJob({ db, visibility, capturing, models, jobs, log, now }: HourlyOptions) {
  const internal = visibility.internal<Tables>()
  /** The mail the Areas set aside, each subject keyed as the table keys it (CAP-23). */
  const setAside = () => capturing.areas().flatMap((area) => (area.setAside ?? []).map((known) => ({ from: known.from, subject: normalised(known.subject, []) })))
  /**
   * Whose verdicts a Member's mail writes: the Almirah's shared ones for a Full Member; a Limited Member's own, so their mail
   * never changes what a Full Member is shown (CAP-33, review finding 5). Every inbox uses the shared ones first.
   */
  const circleOf = (member: { personId: string; role: string }) => (member.role === 'full' ? '' : member.personId)
  const verdictIn = (sender: string, subject: string, circle: string) =>
    internal.selectFrom('subject_verdict').select(['id', 'verdict', 'limited_to', 'decided_by']).where('sender', '=', sender).where('subject', '=', subject).where('limited_to', '=', circle).executeTakeFirst()
  const verdictOf = async (sender: string, subject: string, member: { personId: string; role: string }) =>
    (await verdictIn(sender, subject, '')) ?? (member.role === 'full' ? undefined : await verdictIn(sender, subject, member.personId))
  const remember = async (sender: string, subject: string, verdict: 'read' | 'ignore', decidedBy: 'rule' | 'keyword' | 'model', member: { personId: string; role: string }) => {
    await db.insertInto('subject_verdict').values({ id: newId(), sender, subject, verdict, decided_by: decidedBy, limited_to: circleOf(member) }).onConflict((oc) => oc.doNothing()).execute()
    return (await verdictIn(sender, subject, circleOf(member)))!
  }

  interface Run {
    id: string
    until: number
    budget: { calls: number }
    /** Subjects the model gave no verdict for in this run: not asked again until the next. */
    unclear: Set<string>
  }
  /** `local`: the prompt may hold a credential, so it stays on the family's machines whatever the setting is when it is sent. */
  const ask = (run: Run, system: string, prompt: string, local = false) => {
    if (now() > run.until) throw new RunOver()
    return models.ask('parse-fallback', { system, prompt }, { budget: run.budget, local })
  }

  /** Takes a waiting Capture for this run; false when another run holds it or it no longer waits. */
  const claim = async (run: Run, id: string) =>
    (
      await db
        .updateTable('capture')
        .set({ claim: run.id, claimed_until: now() + CLAIM_MS })
        .where('id', '=', id)
        .where('kind', '=', UNMATCHED)
        .where('status', 'in', ['new', 'ignored'])
        .where((eb) => eb.or([eb('claim', 'is', null), eb('claimed_until', '<', now())]))
        .executeTakeFirst()
    ).numUpdatedRows === 1n

  /** One Capture, as its Member. Throws `Unavailable` when the model cannot be asked, `RunOver` when the run must stop. */
  const handle = async (run: Run, capture: { id: string; raw_text: string; included?: number }, member: { personId: string; role: string }, viewer: Viewer, names: string[], tracked: { address: string; area: string }[]) => {
    const mail = mailOf(capture.raw_text)
    const sender = addressOf(mail.from)
    const subject = normalised(mail.subject, names)
    const included = capture.included === 1
    if (run.unclear.has(`${sender}\n${subject}`)) return
    let verdict = await verdictOf(sender, subject, member)
    // Mail an Area says holds nothing to read, such as a statement's covering note, is set aside by rule, ahead of what the
    // keyword check or a model said before; only a Member's say, and the Include label, stand above it (review of #48 finding 13).
    if (setAside().some((known) => known.from === sender && known.subject === subject) && (!verdict || verdict.decided_by === 'keyword' || verdict.decided_by === 'model')) {
      if (verdict) await db.updateTable('subject_verdict').set({ verdict: 'ignore', decided_by: 'rule' }).where('id', '=', verdict.id).execute()
      verdict = verdict ? { ...verdict, verdict: 'ignore', decided_by: 'rule' } : await remember(sender, subject, 'ignore', 'rule', member)
    }
    if (!verdict && !worthAsking(sender, mail.subject, tracked.map((t) => t.address), included)) verdict = await remember(sender, subject, 'ignore', 'keyword', member)
    if (!verdict) {
      // Step 3: From and Subject only, the subject as the table keys it (masked, no digits or names).
      const { text, complete } = await ask(run, VERDICT, `From: ${sender}\nSubject: ${subject}`)
      const said = complete ? /^\W*(read|ignore)\W*$/i.exec(text)?.[1]?.toLowerCase() : undefined
      if (said !== 'read' && said !== 'ignore') {
        run.unclear.add(`${sender}\n${subject}`)
        return log('A model gave no verdict for a subject; its mail waits for the next run.')
      }
      verdict = await remember(sender, subject, said, 'model', member)
    }
    // A Full Member is shown the subjects of their own inbox (review finding 4).
    if (member.role === 'full') await db.insertInto('subject_seen').values({ id: newId(), verdict_id: verdict.id, person_id: member.personId }).onConflict((oc) => oc.doNothing()).execute()
    const scoped = visibility.scoped<Tables>(viewer)
    if (verdict.verdict === 'ignore' && !included) return void (await scoped.update('capture', capture.id, { status: 'ignored', verdict_id: verdict.id }))
    // shortcut: mail labelled Include from a sender no one Tracks goes to the first Area that reads mail; ask which once there are two.
    const area = capturing.area(tracked.find((t) => isFrom(sender, t.address))?.area ?? '') ?? capturing.areas().find((a) => a.extraction)
    const extraction = area?.extraction
    if (!area || !extraction || !(await claim(run, capture.id))) return
    // Step 4: the body alone, masked (ASK-16). One holding a code or a sign-in link goes only to a local-only job's model,
    // as its text never leaves the machine; otherwise it goes to Review unread (review finding 2).
    const { localOnly } = await models.settingOf('parse-fallback')
    const secret = holdsSecret(mail.text)
    const reply = !localOnly && secret ? undefined : await ask(run, extraction.ask, masked(mail.text, names), secret)
    const verdictId = verdict.id
    // CAP-24 counts only the readings of the verdict's own circle: a Limited Member's never moves a shared count.
    const counts = verdict.limited_to === circleOf(member)
    await db.transaction().execute(async (trx) => {
      const write = visibility.writerIn<Tables>(viewer, trx)
      // Still this run's, still waiting, and still to be read: else another run, or a Member, has decided it meanwhile.
      // The verdict is the job's own table, read in this transaction: `internal()` reads outside it.
      const still = await write.selectFrom('capture').select(['claim', 'status', 'kind']).where('id', '=', capture.id).executeTakeFirst()
      const current = await trx.selectFrom('subject_verdict').select('verdict').where('id', '=', verdictId).executeTakeFirst()
      if (still?.claim !== run.id || still.kind !== UNMATCHED || (still.status !== 'new' && still.status !== 'ignored') || (current?.verdict !== 'read' && !included)) return
      // The Area's own tables, as the same Member, in the same transaction.
      const areaWrite = visibility.writerIn(viewer, trx)
      const fields = maskedFields(await extraction.check(reply?.complete ? answerOf(reply.text, extraction.answers) : undefined, { text: mail.text, date: mail.date, personId: member.personId }, areaWrite))
      await write.update('capture', capture.id, { kind: extraction.kind, fields: JSON.stringify(fields), produced_by: reply ? `model:${reply.model}` : null, verdict_id: verdictId, claim: null, claimed_until: null })
      const status = await area.route({ id: capture.id, kind: extraction.kind, personId: member.personId, fields }, areaWrite)
      await write.update('capture', capture.id, { status })
      // CAP-24, with the Capture's outcome: a reading that was not placed is not counted (review finding 8).
      if (reply && counts) await trx.updateTable('subject_verdict').set((eb) => ({ extracted: eb('extracted', '+', 1) })).where('id', '=', verdictId).execute()
    })
  }

  jobs.define('hourly-mail', async () => {
    const run: Run = { id: newId(), until: now() + RUN_MS, budget: { calls: RUN_CALLS }, unclear: new Set() }
    const tracked = await internal.selectFrom('tracked_sender').select(['address', 'area']).execute()
    // Mail set aside under a verdict a Member has since turned to "read" is read again: only a Member turns one to "read".
    const revived = (await internal.selectFrom('subject_verdict').select('id').where('verdict', '=', 'read').where('decided_by', '=', 'member').execute()).map((v) => v.id)
    const members = await db.selectFrom('member').select(['personId', 'role']).where('left_at', 'is', null).execute()
    try {
      for (const member of members) {
        const viewer = await viewerOf(db, member)
        const scoped = visibility.scoped<Tables>(viewer)
        const names = (await scoped.selectFrom('person').select('name').execute()).map((p) => p.name)
        // A page at a time, by id, so a backfill of thousands never loads every body at once (review finding 10).
        for (let after = ''; ; ) {
          const page = await scoped
            .selectFrom('capture')
            .select(['id', 'raw_text', 'included'])
            .where('kind', '=', UNMATCHED)
            .where('person_id', '=', member.personId)
            .where('id', '>', after)
            .where((eb) => eb.or([eb('status', '=', 'new'), ...(revived.length ? [eb.and([eb('status', '=', 'ignored'), eb('verdict_id', 'in', revived)])] : [])]))
            .orderBy('id')
            .limit(PAGE)
            .execute()
          for (const capture of page) await handle(run, capture, member, viewer, names, tracked)
          if (page.length < PAGE) break
          after = page[page.length - 1]!.id
        }
      }
    } catch (e) {
      if (e instanceof RunOver) return log('The hourly job reached its limit for one run; the rest of the mail no rule read waits for the next run.')
      if (!(e instanceof Unavailable)) throw e
      log(`${e.message} Mail no rule read waits for the next run.`)
    }
  })
  await jobs.every('hourly-mail', 60 * 60_000)
}

/**
 * A rule read a Full Member's message with this sender and subject (CAP-16): the Almirah's shared verdict says so, unless a
 * Member set it, and the Member is shown it. A Limited Member's mail changes nothing a Full Member is shown (review finding 5).
 * Written inside the fetch job's transaction.
 */
export async function ruleRead(trx: Kysely<Database>, sender: string, subject: string, member: { personId: string; role: string }) {
  if (member.role !== 'full') return
  await trx.insertInto('subject_verdict').values({ id: newId(), sender, subject, verdict: 'read', decided_by: 'rule' }).onConflict((oc) => oc.doNothing()).execute()
  await trx.updateTable('subject_verdict').set({ verdict: 'read', decided_by: 'rule' }).where('sender', '=', sender).where('subject', '=', subject).where('limited_to', '=', '').where('decided_by', '!=', 'member').execute()
  const { id } = await trx.selectFrom('subject_verdict').select('id').where('sender', '=', sender).where('subject', '=', subject).where('limited_to', '=', '').executeTakeFirstOrThrow()
  await trx.insertInto('subject_seen').values({ id: newId(), verdict_id: id, person_id: member.personId }).onConflict((oc) => oc.doNothing()).execute()
}
