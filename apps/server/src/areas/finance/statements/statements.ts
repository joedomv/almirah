import type { Core, DocumentTables, TextItem } from '../../../core/core.ts'
import { newId } from '../../../core/db/id.ts'
import type { Scoped, Writer } from '../../../core/visibility/visibility.ts'
import { heldValueOf, keptValue } from '../cross-check.ts'
import type { Tables } from '../schema/tables.ts'

/** The tables a statement reader reads and writes: Finance's, and the Documents it reads from. */
export type StatementTables = Tables & DocumentTables

/** How often new Documents are read: soon after an upload or a fetch, without a hook into either. */
export const STATEMENTS_EVERY_MS = 5 * 60_000

/** HLD-10: a statement a reader knows but could not read. Its Owner can have it read again, or dismiss it. */
export const STATEMENT_UNREAD = 'finance.statement-unread'
/** A Private statement whose Records would go on an Account others see (ADR 0003, #56 review finding 1). */
export const STATEMENT_PRIVATE = 'finance.statement-private'
/** A statement uploaded by hand that names someone other than its uploader (HLD-9, #56 review finding 3). */
export const STATEMENT_HOLDER = 'finance.statement-holder'
/** A statement for a day another statement already gave that Account (#56 review finding 7). */
export const STATEMENT_CONFLICT = 'finance.statement-conflict'

/** Why a PDF whose text could not be taken within the limits was not read. */
const TOO_LARGE = 'Its text could not be read within the limits a PDF is given, so nothing was taken from it.'

/** What placing a statement anyway allows, by the Review item that asked; null: the item is answered by reading it again. */
const ALLOWS: Record<string, Allowance | null> = { [STATEMENT_UNREAD]: null, [STATEMENT_PRIVATE]: 'private', [STATEMENT_HOLDER]: 'holder', [STATEMENT_CONFLICT]: 'conflict' }
export type Allowance = 'private' | 'holder' | 'conflict'

/**
 * A Document's text as every reader gets it, from one extraction in the PDF child process (HLD-8): `pages`, each page's
 * pieces of text where they stand (`{ x, y, text }`, points from the page's bottom left), and `text`, the same pieces merged
 * in reading order.
 */
export interface Extracted {
  pages: TextItem[][]
  text: string
}

/** The Document a statement came from, and what its Owner has allowed for it. */
export interface StatementSource {
  captureId: string
  documentId: string
  ownerId: string
  isPrivate: boolean
  origin: 'upload' | 'gmail'
  /** The file's SHA-256: the same file is never read twice. */
  hash: string
  allowed: readonly Allowance[]
  /** The Accounts others see that its Owner said to place this Private statement on (TXN-25): consent for those, no other (final review, privacy 4). */
  placeOn: readonly string[]
}

/** What became of a statement: its records written, nothing to write (read before), or a Review item for its Owner. */
export type Outcome = 'merged' | 'ignored' | { review: string }

/**
 * One kind of statement (HLD-8). `recognises` says whether a Document is one; `read` reads it whole or says why not, in
 * words that never quote it; `record` writes it, inside the transaction it is given, after any checks of its own.
 */
export interface StatementReader {
  name: string
  recognises(file: Extracted): boolean
  read(file: Extracted): { unread: string } | { record(write: Writer<StatementTables>, source: StatementSource): Promise<Outcome> }
}

const readers = new Map<string, StatementReader>()

/** Adds a kind of statement to the one statements job; a reader of the same name is replaced. Readers are asked in the order added. */
export function registerStatementReader(reader: StatementReader) {
  readers.set(reader.name, reader)
}

/** A statement is untrusted: a reader that fails on one in a way it did not foresee has not read it. */
const attempt = <T>(work: () => T): T | undefined => {
  try {
    return work()
  } catch {
    return undefined
  }
}

const allowedOf = (fields: string | null): Allowance[] => {
  const saved: unknown = fields ? JSON.parse(fields) : null
  const allowed = typeof saved === 'object' && saved !== null && 'allowed' in saved && Array.isArray(saved.allowed) ? saved.allowed : []
  return allowed.filter((allowance): allowance is Allowance => allowance === 'private' || allowance === 'holder' || allowance === 'conflict')
}

/** The Accounts a Private statement's Owner said to place it on, kept on its Capture. */
const placeOnOf = (fields: string | null): string[] => {
  const saved: unknown = fields ? JSON.parse(fields) : null
  const placeOn: unknown = typeof saved === 'object' && saved !== null ? Reflect.get(saved, 'placeOn') : undefined
  return Array.isArray(placeOn) ? placeOn.filter((id): id is string => typeof id === 'string') : []
}

/** The Accounts a `finance.statement-private` item asked about: a bank statement's one, or a CAS's several. */
const askedAbout = (fields: string | null): string[] => {
  const saved: unknown = fields ? JSON.parse(fields) : null
  if (typeof saved !== 'object' || saved === null) return []
  const [account, accounts]: unknown[] = [Reflect.get(saved, 'account'), Reflect.get(saved, 'accounts')]
  return [...(typeof account === 'string' ? [account] : []), ...(Array.isArray(accounts) ? accounts.filter((id): id is string => typeof id === 'string') : [])]
}

const stillNew = async (write: Writer<StatementTables>, captureId: string) => (await write.selectFrom('capture').select('status').where('id', '=', captureId).executeTakeFirst())?.status === 'new'

/** Writes what became of the statement on its Capture, and raises its Review item, held for the Document's Owner. */
async function settle(write: Writer<StatementTables>, captureId: string, ownerId: string, outcome: Outcome, note?: { unread: string }) {
  // A reader's words for why it could not read it, which never quote it, for its Review item to show (#48 review finding 10).
  if (note) {
    const capture = await write.selectFrom('capture').select('fields').where('id', '=', captureId).executeTakeFirst()
    const saved: Record<string, unknown> = capture?.fields ? JSON.parse(capture.fields) : {}
    await write.update('capture', captureId, { fields: JSON.stringify({ ...saved, ...note }) })
  }
  if (typeof outcome === 'string') {
    await write.update('capture', captureId, { status: outcome })
    return outcome
  }
  await write.insert('review_item', { id: newId(), capture_id: captureId, person_id: ownerId, kind: outcome.review })
  await write.update('capture', captureId, { status: 'review' })
  return 'review' as const
}

/**
 * Reads one Document's statement, as its Owner: one extraction, then each reader in turn is asked whether it knows it; the
 * first that does reads it. 'unknown': it was read whole and no reader knows it. 'waiting': its file could not be read now, and it is left as it was.
 */
export async function readOne(core: Pick<Core, 'document'>, scoped: Scoped<StatementTables>, captureId: string): Promise<'merged' | 'ignored' | 'review' | 'waiting' | 'unknown'> {
  const capture = await scoped
    .selectFrom('capture')
    .innerJoin('document', 'document.id', 'capture.document_id')
    .select(['capture.fields', 'document.id as documentId', 'document.private', 'document.source', 'document.hash', 'document.owner_id'])
    .where('capture.id', '=', captureId)
    .where('capture.status', '=', 'new')
    .executeTakeFirst()
  const ownerId = scoped.viewer.personId
  if (!capture || capture.owner_id !== ownerId) return 'waiting'
  const file = await core.document(scoped, capture.documentId).catch(() => undefined)
  // An open PDF whose text took more than the child's limits allow (time, memory, or a reply over PDF_REPLY_BYTES) is said to
  // its Owner, who may have it read again; one that cannot be had now waits (#48 review finding 11).
  if (file?.state === 'unreadable' || (file?.state === 'open' && !file.pages)) {
    return scoped.transaction(async (write) => ((await stillNew(write, captureId)) ? settle(write, captureId, ownerId, { review: STATEMENT_UNREAD }, { unread: TOO_LARGE }) : 'waiting'))
  }
  if (file?.state !== 'open' || !file.pages) return 'waiting'
  const extracted: Extracted = { pages: file.pages, text: file.text ?? '' }
  const reader = [...readers.values()].find((known) => attempt(() => known.recognises(extracted)) === true)
  // Read whole, and no reader knows it: only this may be remembered (health 3); anything above can pass and is tried again.
  if (!reader) return 'unknown'
  const reading = attempt(() => reader.read(extracted)) ?? { unread: 'The reader failed on it.' }
  const source: StatementSource = { captureId, documentId: capture.documentId, ownerId, isPrivate: capture.private === 1, origin: capture.source, hash: capture.hash, allowed: allowedOf(capture.fields), placeOn: placeOnOf(capture.fields) }
  try {
    return await scoped.transaction(async (write) => {
      if (!(await stillNew(write, captureId))) return 'waiting'
      return 'unread' in reading ? settle(write, captureId, ownerId, { review: STATEMENT_UNREAD }, { unread: reading.unread }) : settle(write, captureId, ownerId, await reading.record(write, source))
    })
  } catch {
    // Recognised, but writing it failed unforeseen: nothing of it was kept, and its Owner can have it read again.
    return scoped.transaction(async (write) => ((await stillNew(write, captureId)) ? settle(write, captureId, ownerId, { review: STATEMENT_UNREAD }) : 'waiting'))
  }
}

/**
 * TXN-25, review finding 3: the Private statements already loaded on a proposal that a confirmation would put where Members
 * who do not see them would see them (`widens`), and that their Owner has not placed on `targetId`, once or always. Each
 * gets the same question a statement for such an Account gets, `finance.statement-private`, held for its Owner, about
 * `targetId`; nothing moves meanwhile. Returns how many wait.
 */
export async function unplaced(write: Writer<StatementTables>, proposalId: string, targetId: string, widens: (documentId: string) => Promise<boolean>) {
  const personId = write.viewer.personId
  const behind = await write
    .selectFrom('statement')
    .innerJoin('capture', 'capture.id', 'statement.capture_id')
    .innerJoin('document', 'document.id', 'capture.document_id')
    .select(['capture.id as captureId', 'capture.fields', 'statement.rule', 'document.id as documentId'])
    .where('statement.account_id', '=', proposalId)
    .where('document.private', '=', 1)
    .execute()
  let waiting = 0
  for (const statement of behind) {
    if (!(await widens(statement.documentId))) continue
    const saved: unknown = statement.fields ? JSON.parse(statement.fields) : null
    const placedThere = typeof saved === 'object' && saved !== null && placeOnOf(statement.fields).includes(targetId)
    const always = await write.selectFrom('statement_always').select('id').where('account_id', '=', targetId).where('person_id', '=', personId).where('reader', '=', statement.rule).executeTakeFirst()
    if (placedThere || always) continue
    waiting++
    if (await write.selectFrom('review_item').select('id').where('capture_id', '=', statement.captureId).where('kind', '=', STATEMENT_PRIVATE).executeTakeFirst()) continue
    await write.update('capture', statement.captureId, { fields: JSON.stringify({ ...(typeof saved === 'object' && saved), account: targetId, reader: statement.rule }) })
    await settle(write, statement.captureId, personId, { review: STATEMENT_PRIVATE })
  }
  return waiting
}

// shortcut: which Captures no reader knew, in memory, so each is extracted once per start and per set of readers; a restart
// looks at them all again. Store it if restarts get frequent or the waiting pile large.
const declined = new Map<string, string>()

/** Health 2: the most Documents one run reads for one Member before other work runs; the rest go on behind it. */
export const STATEMENTS_BATCH = 5

/**
 * The one statements job (HLD-8, HLD-10), run for each Member as them (`core.memberJob`): each of their open PDF Documents
 * not yet read is offered to the readers. One no reader knows stays as it was, for a reader added later. One that fails
 * fails alone: the queue goes on.
 */
export const readStatements = (core: Core) => async (scoped: Scoped<StatementTables>, late: () => boolean = () => false) => {
  const waiting = await scoped
    .selectFrom('capture')
    .innerJoin('document', 'document.id', 'capture.document_id')
    .select('capture.id')
    .where('capture.kind', '=', 'document')
    .where('capture.status', '=', 'new')
    .where('capture.person_id', '=', scoped.viewer.personId)
    .where('document.type', '=', 'application/pdf')
    .orderBy('capture.id')
    .execute()
  const known = [...readers.keys()].join('\n')
  let read = 0
  for (const { id } of waiting) {
    if (declined.get(id) === known) continue
    if (read >= STATEMENTS_BATCH || late()) return 'more' as const
    read++
    // Health 3: only a Document read whole that no reader knows is set aside; one that failed for now is tried next run.
    if ((await readOne(core, scoped, id).catch(() => 'waiting' as const)) === 'unknown') declined.set(id, known)
    else declined.delete(id)
  }
}

/**
 * A Member's decision on a statement's Review item, held for them: `place` reads it again with what the item asked
 * allowed, recorded on its Capture; `retry` reads an unread one again. Undefined: no such item of theirs.
 */
export async function decided(core: Core, scoped: Scoped<StatementTables>, itemId: string, choice: 'place' | 'retry', always = false) {
  const captureId = await scoped.transaction(async (write) => {
    const item = await write
      .selectFrom('review_item')
      .innerJoin('capture', 'capture.id', 'review_item.capture_id')
      .select(['review_item.id', 'review_item.kind', 'review_item.capture_id', 'capture.fields', 'capture.source'])
      .where('review_item.id', '=', itemId)
      .where('review_item.person_id', '=', scoped.viewer.personId)
      .executeTakeFirst()
    const allowance = item ? ALLOWS[item.kind] : undefined
    if (!item || allowance === undefined) return undefined
    if ((choice === 'retry') !== (allowance === null) || (always && allowance !== 'private')) return 'refused' as const
    // TXN-25: "always for this Account": this reader's statements of this Member's go on it by themselves from now on.
    if (always) {
      const saved: unknown = item.fields ? JSON.parse(item.fields) : null
      const [accountId, reader]: unknown[] = typeof saved === 'object' && saved !== null ? [Reflect.get(saved, 'account'), Reflect.get(saved, 'reader')] : []
      if (typeof accountId !== 'string' || typeof reader !== 'string' || !(await write.selectFrom('account').select('id').where('id', '=', accountId).executeTakeFirst())) return 'refused' as const
      const had = await write.selectFrom('statement_always').select('id').where('account_id', '=', accountId).where('person_id', '=', scoped.viewer.personId).where('reader', '=', reader).executeTakeFirst()
      if (!had) await write.insert('statement_always', { id: newId(), account_id: accountId, person_id: scoped.viewer.personId, reader })
    }
    await write.delete('review_item', item.id)
    // #59 review finding 3: an INDmoney value held for an Account others see is placed from its Capture, as the Member said.
    const value = item.source === 'indmoney' ? heldValueOf(item.fields) : undefined
    if (value) {
      await keptValue(write, value.account, value.onDate, value.valueMinor)
      await write.update('capture', item.capture_id, { status: 'merged' })
      return 'placed' as const
    }
    const allowed = [...allowedOf(item.fields), ...(allowance ? [allowance] : [])]
    // Final review, privacy 4: placing it is consent for the Accounts the item named; another one asks again.
    const placeOn = [...placeOnOf(item.fields), ...(allowance === 'private' ? askedAbout(item.fields) : [])]
    // Loaded already, on a proposal (review finding 3): the answer is kept for its confirmation, and nothing is read again.
    if (await write.selectFrom('statement').select('id').where('capture_id', '=', item.capture_id).executeTakeFirst()) {
      const saved: unknown = item.fields ? JSON.parse(item.fields) : null
      await write.update('capture', item.capture_id, { status: 'merged', fields: JSON.stringify({ ...(typeof saved === 'object' && saved), allowed, placeOn }) })
      return 'placed' as const
    }
    await write.update('capture', item.capture_id, { status: 'new', fields: JSON.stringify({ allowed, placeOn }) })
    return item.capture_id
  })
  if (captureId === 'placed') return 'merged' as const
  if (captureId === undefined || captureId === 'refused') return captureId
  const outcome = await readOne(core, scoped, captureId)
  return outcome === 'unknown' ? ('waiting' as const) : outcome
}
