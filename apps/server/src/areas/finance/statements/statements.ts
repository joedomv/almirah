import type { Core, DocumentTables, TextItem } from '../../../core/core.ts'
import { newId } from '../../../core/db/id.ts'
import type { Scoped, Writer } from '../../../core/visibility/visibility.ts'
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

const stillNew = async (write: Writer<StatementTables>, captureId: string) => (await write.selectFrom('capture').select('status').where('id', '=', captureId).executeTakeFirst())?.status === 'new'

/** Writes what became of the statement on its Capture, and raises its Review item, held for the Document's Owner. */
async function settle(write: Writer<StatementTables>, captureId: string, ownerId: string, outcome: Outcome) {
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
 * first that does reads it. 'waiting': no reader knows it, or its file could not be read now, and it is left as it was.
 */
export async function readOne(core: Core, scoped: Scoped<StatementTables>, captureId: string): Promise<'merged' | 'ignored' | 'review' | 'waiting'> {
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
  if (file?.state !== 'open' || !file.pages) return 'waiting'
  const extracted: Extracted = { pages: file.pages, text: file.text ?? '' }
  const reader = [...readers.values()].find((known) => attempt(() => known.recognises(extracted)) === true)
  if (!reader) return 'waiting'
  const reading = attempt(() => reader.read(extracted)) ?? { unread: 'The reader failed on it.' }
  const source: StatementSource = { captureId, documentId: capture.documentId, ownerId, isPrivate: capture.private === 1, origin: capture.source, hash: capture.hash, allowed: allowedOf(capture.fields) }
  try {
    return await scoped.transaction(async (write) => {
      if (!(await stillNew(write, captureId))) return 'waiting'
      return settle(write, captureId, ownerId, 'unread' in reading ? { review: STATEMENT_UNREAD } : await reading.record(write, source))
    })
  } catch {
    // Recognised, but writing it failed unforeseen: nothing of it was kept, and its Owner can have it read again.
    return scoped.transaction(async (write) => ((await stillNew(write, captureId)) ? settle(write, captureId, ownerId, { review: STATEMENT_UNREAD }) : 'waiting'))
  }
}

// shortcut: which Captures no reader knew, in memory, so each is extracted once per start and per set of readers; a restart
// looks at them all again. Store it if restarts get frequent or the waiting pile large.
const declined = new Map<string, string>()

/**
 * The one statements job (HLD-8, HLD-10), run for each Member as them (`core.memberJob`): each of their open PDF Documents
 * not yet read is offered to the readers. One no reader knows stays as it was, for a reader added later. One that fails
 * fails alone: the queue goes on.
 */
export const readStatements = (core: Core) => async (scoped: Scoped<StatementTables>) => {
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
  for (const { id } of waiting) {
    if (declined.get(id) === known) continue
    if ((await readOne(core, scoped, id).catch(() => 'waiting' as const)) === 'waiting') declined.set(id, known)
    else declined.delete(id)
  }
}

/**
 * A Member's decision on a statement's Review item, held for them: `place` reads it again with what the item asked
 * allowed, recorded on its Capture; `retry` reads an unread one again. Undefined: no such item of theirs.
 */
export async function decided(core: Core, scoped: Scoped<StatementTables>, itemId: string, choice: 'place' | 'retry') {
  const captureId = await scoped.transaction(async (write) => {
    const item = await write
      .selectFrom('review_item')
      .innerJoin('capture', 'capture.id', 'review_item.capture_id')
      .select(['review_item.id', 'review_item.kind', 'review_item.capture_id', 'capture.fields'])
      .where('review_item.id', '=', itemId)
      .where('review_item.person_id', '=', scoped.viewer.personId)
      .executeTakeFirst()
    const allowance = item ? ALLOWS[item.kind] : undefined
    if (!item || allowance === undefined) return undefined
    if ((choice === 'retry') !== (allowance === null)) return 'refused' as const
    await write.delete('review_item', item.id)
    await write.update('capture', item.capture_id, { status: 'new', fields: JSON.stringify({ allowed: [...allowedOf(item.fields), ...(allowance ? [allowance] : [])] }) })
    return item.capture_id
  })
  return captureId === undefined || captureId === 'refused' ? captureId : readOne(core, scoped, captureId)
}
