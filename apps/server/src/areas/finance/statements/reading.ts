import { sql } from 'kysely'
import { settled } from '../../../core/core.ts'
import type { Core, DocumentFile, DocumentTables } from '../../../core/core.ts'
import { newId } from '../../../core/db/id.ts'
import type { Scoped, Writer } from '../../../core/visibility/visibility.ts'
import { candidates, classify, join, link, made, raise, sameReference, type Placed, type Readable } from '../merging.ts'
import { shifted } from '../parsers/alert.ts'
import { named, propose } from '../proposed.ts'
import { questioned } from '../questions.ts'
import type { Tables } from '../schema/tables.ts'
import { statementRules } from './index.ts'
import { addsUp, isDebt, looksLikeStatement, ruleFor, type Statement, type StatementRule } from './statement.ts'

// Bank and card statements (TXN-23 to TXN-28): each new Document of a Member's is read, as them, by the rule for its
// format; its rows become Captures on the one Account it names, its closing balance a Balance snapshot, checked.

type StatementTables = Tables & DocumentTables

/** Statements are looked for every five minutes, a few Documents a Member at a time: each is read in its own child process. */
export const STATEMENTS_EVERY_MS = 5 * 60_000
const PAGE = 10

/** What a Document turned out to be. */
type Examined = { outcome: 'not-a-statement' } | { outcome: 'unreadable'; rule?: StatementRule; reason: string } | { outcome: 'read'; rule: StatementRule; statement: Statement }

/** The words a Member is shown for a statement that could not be loaded (TXN-27). */
const NO_RULE = 'No rule reads this statement\'s format yet.'
const NOT_READ = 'Its rule could not read every row and its balances.'
const NOT_ADDING_UP = 'Its rows do not take its opening balance to its closing one, so none was loaded.'
const TWO_ACCOUNTS = 'More than one of your Accounts has the account or card it names.'

/** Which rule reads a Document, and what it read. Never throws: a hostile PDF is at worst unreadable. */
function examined(file: DocumentFile): Examined {
  if (file.state !== 'open' || !file.pages) return { outcome: 'not-a-statement' }
  try {
    const rule = ruleFor(statementRules, file.pages)
    if (!rule) return looksLikeStatement(file.text ?? '') ? { outcome: 'unreadable', reason: NO_RULE } : { outcome: 'not-a-statement' }
    const read = rule.read(file.pages)
    // The rule's own words: which page, and which check failed (review finding 10).
    if (typeof read === 'string') return { outcome: 'unreadable', rule, reason: read }
    if (!addsUp(read)) return { outcome: 'unreadable', rule, reason: NOT_ADDING_UP }
    return { outcome: 'read', rule, statement: read }
  } catch {
    return { outcome: 'unreadable', reason: NOT_READ }
  }
}

/**
 * Finance's statement job, for one Member as them (`core.memberJob`): their own Documents not yet looked at are read outside
 * any transaction, then recorded in one, checked again inside it. A Document that is no statement is left `new`, for other Areas.
 */
export const readStatements = (core: Core) => async (scoped: Scoped<StatementTables>) => {
  const waiting = await scoped
    .selectFrom('capture')
    .select(['id', 'document_id', 'source'])
    .where('kind', '=', 'document')
    .where('status', '=', 'new')
    .where('person_id', '=', scoped.viewer.personId)
    .where('document_id', 'is not', null)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('statement').select('statement.id').whereRef('statement.capture_id', '=', 'capture.id'))))
    .orderBy('id')
    .limit(PAGE)
    .execute()
  // A statement whose check waited on Review is checked once nothing holds it back, however its rows left Review (TXN-24).
  const pending = await scoped.selectFrom('statement').select('id').where('outcome', '=', 'read').where('gap_minor', 'is', null).orderBy('id').execute()
  for (const { id } of pending) await scoped.transaction((write) => checked(write, id))
  for (const capture of waiting) {
    const file = await core.document(scoped, capture.document_id!, { layout: true })
    if (!file) continue
    const found = examined(file)
    await scoped.transaction(async (write) => {
      const still = await write.selectFrom('capture').select('status').where('id', '=', capture.id).executeTakeFirst()
      const seen = await write.selectFrom('statement').select('id').where('capture_id', '=', capture.id).executeTakeFirst()
      if (still?.status !== 'new' || seen) return
      await recorded(write, { id: capture.id, personId: scoped.viewer.personId, documentId: capture.document_id!, source: capture.source }, found)
      // CAT-13: what the Member is asked about the payments it made, as after any batch of Captures.
      await questioned(write, core.today())
    })
  }
}

type DocumentCapture = { id: string; personId: string; documentId: string; source: string }

async function recorded(write: Writer<StatementTables>, document: DocumentCapture, found: Examined) {
  const id = newId()
  if (found.outcome !== 'read') {
    await write.insert('statement', { id, capture_id: document.id, outcome: found.outcome, rule: found.outcome === 'unreadable' ? (found.rule?.id ?? null) : null, reason: found.outcome === 'unreadable' ? found.reason : null })
    // TXN-27: kept as a Document; its Owner is told in Review.
    if (found.outcome === 'unreadable') await raise(write, document, 'finance.statement-unreadable')
    return
  }
  const { rule, statement } = found
  // TXN-8: the one Account of the Member's own or the Almirah's that its institution and identifier name; none proposes one.
  const matches = await named(write, document.personId, statement.institution, statement.identifier)
  if (matches.length > 1) {
    await write.insert('statement', { id, capture_id: document.id, outcome: 'unreadable', rule: rule.id, reason: TWO_ACCOUNTS })
    await raise(write, document, 'finance.statement-unreadable')
    return
  }
  const account = matches[0] ?? (await propose(write, document.personId, statement))
  const record = { id, capture_id: document.id, rule: rule.id, account_id: account.id, from_date: statement.from, to_date: statement.to, opening_minor: statement.openingMinor, closing_minor: statement.closingMinor }
  // A statement is placed by itself only when everyone who sees the Account sees the Document too: a Private statement on
  // an Account others see waits for its Owner, and nothing of it is written (TXN-25).
  if (!(await write.alsoSeen('account', account.id, [{ table: 'document', id: document.documentId }]))) {
    await write.insert('statement', { ...record, outcome: 'held', held: JSON.stringify({ rule: rule.id, statement }) })
    await raise(write, document, 'finance.statement-shared')
    return
  }
  await write.insert('statement', { ...record, outcome: 'read' })
  await loaded(write, document, id, rule, statement, account)
}

/** A statement's rows as Captures on its Account, placed; its closing balance kept; its balance checked (TXN-24, TXN-25). */
async function loaded(write: Writer<Tables>, document: DocumentCapture, id: string, rule: Pick<StatementRule, 'id' | 'kind'>, statement: Statement, account: Placed) {
  const rows: Readable[] = []
  const seen = new Map<string, number>()
  for (const row of statement.rows) {
    const same = [row.date, row.direction, row.amountMinor, (row.description ?? '').replace(/\s+/g, ' ').trim().toUpperCase()].join('|')
    const nth = seen.get(same) ?? 0
    seen.set(same, nth + 1)
    const fields = { institution: statement.institution, identifier: statement.identifier, accountKind: statement.accountKind, currency: statement.currency, ...row, statement: true as const, statementRow: `${same}|${nth}` }
    const capture = { id: newId(), personId: document.personId, fields }
    // Each row a Capture of the Document's Owner, Private, until its Transaction's Account shows it (TXN-25, APP-32).
    await write.insert('capture', {
      id: capture.id,
      kind: rule.kind,
      person_id: document.personId,
      private: 1,
      source: document.source,
      raw_text: [row.date, row.description ?? '', row.direction, String(row.amountMinor)].join(' '),
      fields: JSON.stringify(fields),
      produced_by: `rule:${rule.id}`,
      document_id: document.documentId,
    })
    rows.push(capture)
  }
  const statuses = await placedRows(write, account, rows)
  for (const [n, row] of rows.entries()) await write.update('capture', row.id, { status: statuses[n]! })
  // TXN-25: its closing balance is a Balance snapshot on its last day.
  await write.insert('balance_snapshot', { id: newId(), account_id: account.id, on_date: statement.to, amount_minor: statement.closingMinor, source: 'statement' })
  await write.update('capture', document.id, { status: 'merged' })
  await checked(write, id)
}

/**
 * TXN-25: the Owner of a held Private statement places it on the Account others see, or leaves it unread. Undefined when
 * the item is not theirs or its Account is gone for them.
 */
export async function placeHeld(write: Writer<Tables>, captureId: string, place: boolean) {
  const held = await write.selectFrom('statement').innerJoin('capture', 'capture.id', 'statement.capture_id').select(['statement.id', 'statement.held', 'statement.account_id', 'capture.document_id', 'capture.person_id', 'capture.source']).where('statement.capture_id', '=', captureId).where('statement.outcome', '=', 'held').executeTakeFirst()
  if (!held?.held || !held.document_id || !held.person_id) return undefined
  if (!place) {
    await write.update('statement', held.id, { outcome: 'left', held: null })
    return 'ignored' as const
  }
  const account = await write.selectFrom('account').select(['id', 'owner_id']).where('id', '=', held.account_id ?? '').executeTakeFirst()
  const { rule, statement }: { rule: string; statement: Statement } = JSON.parse(held.held)
  const known = statementRules.find((each) => each.id === rule)
  if (!account || !known) return undefined
  await write.update('statement', held.id, { outcome: 'read', held: null })
  await loaded(write, { id: captureId, personId: held.person_id, documentId: held.document_id, source: held.source }, held.id, known, statement, account)
  // Placed, it may have raised a balance gap on the same Capture (TXN-24).
  const now = await write.selectFrom('capture').select('status').where('id', '=', captureId).executeTakeFirst()
  return now?.status === 'review' && (await write.selectFrom('review_item').select('id').where('capture_id', '=', captureId).where('kind', '=', 'finance.balance-gap').executeTakeFirst()) ? ('review' as const) : ('merged' as const)
}

/** The Transaction on the Account a statement row with this identity is already behind, if any. */
async function loadedRow(write: Writer<Tables>, accountId: string, identity: string, except: readonly string[]) {
  const row = await write
    .selectFrom('transaction_capture')
    .innerJoin('capture', 'capture.id', 'transaction_capture.capture_id')
    .innerJoin('transaction', 'transaction.id', 'transaction_capture.transaction_id')
    .select('transaction.id')
    .where('transaction.account_id', '=', accountId)
    .where('capture.kind', 'like', 'finance.statement.%')
    .where(sql<string>`json_extract(capture.fields, '$.statementRow')`, '=', identity)
    .$if(except.length > 0, (query) => query.where('transaction.id', 'not in', except))
    .executeTakeFirst()
  return row?.id
}

/**
 * The Transactions the other rows of a statement row's statement are behind: never a choice for it in Review, since one
 * row of a statement is never the same payment as another (review finding 5).
 */
export async function siblingsTaken(write: Writer<Tables>, captureId: string): Promise<string[]> {
  const row = await write.selectFrom('capture').select(['document_id', 'kind']).where('id', '=', captureId).executeTakeFirst()
  if (!row?.document_id || !row.kind.startsWith('finance.statement.')) return []
  const taken = await write
    .selectFrom('transaction_capture')
    .innerJoin('capture', 'capture.id', 'transaction_capture.capture_id')
    .select('transaction_capture.transaction_id')
    .where('capture.document_id', '=', row.document_id)
    .where('capture.kind', '=', row.kind)
    .where('capture.id', '!=', captureId)
    .execute()
  return taken.map((t) => t.transaction_id)
}

/** Days between two `YYYY-MM-DD` days, either way round. */
const daysApart = (one: string, other: string) => Math.abs(Date.parse(one) - Date.parse(other)) / 86_400_000

/** TXN-10, TXN-13: the Transactions on the Account that carry a row's reference, in its direction, within three days, whatever their amounts. */
async function referenced(write: Writer<Tables>, accountId: string, { reference, direction, date }: Readable['fields'], except: readonly string[]) {
  const ours = sameReference(reference)
  if (ours === null) return []
  return write
    .selectFrom('transaction')
    .select('id')
    .where('account_id', '=', accountId)
    .where('direction', '=', direction)
    .where('reference', '=', ours)
    .where('on_date', '>=', shifted(date, -3))
    .where('on_date', '<=', shifted(date, 3))
    .$if(except.length > 0, (query) => query.where('id', 'not in', except))
    .execute()
}

/**
 * TXN-10 to TXN-13, TXN-28: a statement's rows on its Account. A row joins the one Transaction with its reference, whatever
 * the amounts: the statement's amount and date win. Without a reference to settle it, a row joins a provisional Transaction
 * only when they agree on amount and direction, are at most a day apart, and nothing else in the three-day window could be
 * either: no other Transaction the row, no other row of the statement the Transaction. Anything else that could match waits
 * in Review as a suspected duplicate; no match is a confirmed Transaction of its own. What a row joins or makes is no
 * candidate for the rows after it, so two equal payments in one statement are two Transactions.
 */
async function placedRows(write: Writer<Tables>, account: Placed, rows: readonly Readable[]) {
  const claims = new Map<string, number>()
  for (const row of rows) for (const t of (await candidates(write, account.id, row.fields)).all) claims.set(t.id, (claims.get(t.id) ?? 0) + 1)
  const taken: string[] = []
  const statuses: ('merged' | 'review')[] = []
  const joined = async (row: Readable, id: string) => {
    taken.push(id)
    statuses.push(await join(write, row, account, id))
  }
  for (const row of rows) {
    // The same row of an overlapping statement, already loaded, is that Transaction (review finding 5).
    const again = await loadedRow(write, account.id, row.fields.statementRow ?? '', taken)
    if (again) {
      await joined(row, again)
      continue
    }
    const byReference = await referenced(write, account.id, row.fields, taken)
    if (byReference.length === 1) {
      await joined(row, byReference[0]!.id)
      continue
    }
    const { all } = await candidates(write, account.id, row.fields, taken)
    const [only] = all
    if (byReference.length === 0 && only && all.length === 1 && only.status === 'provisional' && claims.get(only.id) === 1 && daysApart(only.on_date, row.fields.date) <= 1) await joined(row, only.id)
    else if (byReference.length > 0 || all.length > 0) statuses.push(await raise(write, row, 'finance.duplicate', account))
    else {
      const id = await made(write, row, account)
      taken.push(id)
      await link(write, row.id, id)
      statuses.push(await classify(write, id, row))
    }
  }
  return statuses
}

/**
 * TXN-24: once none of its rows waits in Review, a statement's closing balance is checked against the last statement's
 * before it (or its own opening balance, for the first) plus the Transactions on the Account since. A gap is kept on the
 * statement and raised for whoever reviews the Account: "balance doesn't add up".
 */
export async function checked(write: Writer<Tables>, statementId: string, again = false) {
  const statement = await write.selectFrom('statement').select(['id', 'capture_id', 'account_id', 'from_date', 'to_date', 'opening_minor', 'closing_minor', 'gap_minor']).where('id', '=', statementId).executeTakeFirst()
  const account = statement?.account_id ? await write.selectFrom('account').select(['id', 'owner_id', 'kind']).where('id', '=', statement.account_id).executeTakeFirst() : undefined
  if (!statement || !account || (statement.gap_minor !== null && !again)) return
  const capture = await write.selectFrom('capture').select(['document_id', 'person_id']).where('id', '=', statement.capture_id).executeTakeFirstOrThrow()
  // Only a row not yet placed holds it back: one behind a Transaction counts already, whatever else Review asks of it.
  const waiting = await write
    .selectFrom('capture')
    .select('id')
    .where('document_id', '=', capture.document_id)
    .where('kind', 'like', 'finance.statement.%')
    .where('status', '=', 'review')
    .where((eb) => eb.not(eb.exists(eb.selectFrom('transaction_capture').select('transaction_capture.id').whereRef('transaction_capture.capture_id', '=', 'capture.id'))))
    .executeTakeFirst()
  if (waiting) return
  const [from, to, closing] = [statement.from_date!, statement.to_date!, statement.closing_minor!]
  const last = await write.selectFrom('balance_snapshot').select(['on_date', 'amount_minor']).where('account_id', '=', account.id).where('source', '=', 'statement').where('on_date', '<', to).orderBy('on_date', 'desc').orderBy('id', 'desc').executeTakeFirst()
  const base = last ?? { on_date: shifted(from, -1), amount_minor: statement.opening_minor! }
  const since = await write.selectFrom('transaction').select(['direction', 'amount_minor']).where('account_id', '=', account.id).where('on_date', '>', base.on_date).where('on_date', '<=', to).execute()
  // A debt grows with debits; anything else with credits.
  const sign = isDebt(account.kind) ? -1 : 1
  const gap = closing - since.reduce((sum, t) => sum + (t.direction === 'credit' ? sign : -sign) * t.amount_minor, base.amount_minor)
  await write.update('statement', statement.id, { gap_minor: gap })
  const flag = await write.selectFrom('review_item').select(['id', 'capture_id']).where('capture_id', '=', statement.capture_id).where('kind', '=', 'finance.balance-gap').executeTakeFirst()
  if (gap === 0 && flag) await settled(write, flag, 'merged')
  if (gap !== 0 && !flag) {
    // Flagged once before and cleared, its Capture is already seen as the Account is.
    const about = await write.selectFrom('capture_account').select('id').where('capture_id', '=', statement.capture_id).executeTakeFirst()
    if (about) {
      await write.insert('review_item', { id: newId(), capture_id: statement.capture_id, person_id: account.owner_id, kind: 'finance.balance-gap' })
      await write.update('capture', statement.capture_id, { status: 'review' })
    } else await raise(write, { id: statement.capture_id, personId: capture.person_id }, 'finance.balance-gap', account)
  }
  // An earlier statement arriving later is the next one's base: that one is checked again, its gap raised or cleared (review finding 9).
  if (!again) {
    const next = await write.selectFrom('statement').select('id').where('account_id', '=', account.id).where('outcome', '=', 'read').where('to_date', '>', to).where('gap_minor', 'is not', null).orderBy('to_date').orderBy('id').executeTakeFirst()
    if (next) await checked(write, next.id, true)
  }
}

/** TXN-24: the days between the statement a check was based on and this one's first day, which no statement covers; null when none. */
export async function uncovered(write: Writer<Tables>, accountId: string, from: string, to: string) {
  const last = await write.selectFrom('balance_snapshot').select('on_date').where('account_id', '=', accountId).where('source', '=', 'statement').where('on_date', '<', to).orderBy('on_date', 'desc').executeTakeFirst()
  return last && last.on_date < shifted(from, -1) ? { from: shifted(last.on_date, 1), to: shifted(from, -1) } : null
}

/** A statement row's Review item was decided: its statement is checked once none of its rows waits any more (TXN-24). */
export async function rowDecided(write: Writer<Tables>, rowCaptureId: string) {
  const statement = await write
    .selectFrom('capture as row')
    .innerJoin('capture as document', 'document.document_id', 'row.document_id')
    .innerJoin('statement', 'statement.capture_id', 'document.id')
    .select('statement.id')
    .where('row.id', '=', rowCaptureId)
    .where('document.kind', '=', 'document')
    .where('statement.outcome', '=', 'read')
    .executeTakeFirst()
  if (statement) await checked(write, statement.id)
}
