import { sql } from 'kysely'
import { settled } from '../../../core/core.ts'
import type { Scoped, Writer } from '../../../core/visibility/visibility.ts'
import { newId } from '../../../core/db/id.ts'
import { estimated, statedDue } from '../bills.ts'
import { candidates, classify, join, link, made, raise, sameReference, type Placed, type Readable } from '../merging.ts'
import { shifted } from '../parsers/alert.ts'
import { named, propose } from '../proposed.ts'
import { questioned } from '../questions.ts'
import type { Tables } from '../schema/tables.ts'
import { statementRules } from './index.ts'
import { linesOf, wordsOf } from './layout.ts'
import { addsUp, isDebt, masked, type Statement, type StatementRule } from './statement.ts'
import { STATEMENT_PRIVATE, STATEMENT_UNREAD, type Outcome, type StatementReader, type StatementSource, type StatementTables } from './statements.ts'

// Bank and card statements (TXN-23 to TXN-28): each rule is a reader of the one statements job (#56), which extracts a
// Document once, in the PDF child, and asks each reader in turn. Its rows become Captures on the one Account it names, its
// closing balance a Balance snapshot, checked.

/** The words a Member is shown when a statement that adds up still cannot be loaded (TXN-27). */
const NOT_ADDING_UP = 'Its rows do not take its opening balance to its closing one, so none was loaded.'
const ANOTHER_KIND = 'The Account it names is of another kind or currency, so nothing was put on it.'
const TWO_ACCOUNTS = 'More than one of your Accounts has the account or card it names, so none was chosen.'

/** A rule as a reader of the one statements job: it recognises its format, reads it whole or says why not, and records it. */
const readerOf = (today: () => string) => (rule: StatementRule): StatementReader => ({
  name: rule.id,
  recognises: ({ pages }) => {
    const text = wordsOf(pages).map((page) => linesOf(page).map((line) => line.text).join('\n')).join('\n')
    return rule.recognise.every((pattern) => pattern.test(text))
  },
  read: ({ pages }) => {
    const read = rule.read(wordsOf(pages))
    // The rule's own words: which page, and which check failed (review finding 10).
    if (typeof read === 'string') return { unread: read }
    if (!addsUp(read)) return { unread: NOT_ADDING_UP }
    return { record: (write, source) => recorded(write, source, rule, read, today) }
  },
})

/** Finance's bank and card statement readers, one per rule (TXN-26), registered with the statements job. */
export const bankStatementReaders = (today: () => string): readonly StatementReader[] => statementRules.map(readerOf(today))

/** A statement held back says why on its Capture, so its Review item can show it. Kept beside what the Owner has allowed. */
export async function noted(write: Writer<StatementTables>, source: StatementSource, note: Record<string, unknown>) {
  const capture = await write.selectFrom('capture').select('fields').where('id', '=', source.captureId).executeTakeFirst()
  const saved: Record<string, unknown> = capture?.fields ? JSON.parse(capture.fields) : {}
  await write.update('capture', source.captureId, { fields: JSON.stringify({ ...saved, ...note }) })
}

/** What each reader's statements are called, for where "always" is said (TXN-25). */
const TITLES: Record<string, string> = { 'hdfc.savings-statement': 'HDFC Bank savings statements', 'hdfc.card-statement': 'HDFC Bank credit card statements', 'icici.savings-statement': 'ICICI Bank savings statements', 'icici.card-statement': 'ICICI Bank credit card statements', 'idfc.savings-statement': 'IDFC FIRST Bank savings statements', 'icici.overdraft-statement': 'ICICI Bank Money Saver (Overdraft loan) statements', indmoney: 'INDmoney values' }

/** TXN-25: "always for this Account", said in words where it is set and where it is turned off. */
export const alwaysSays = (reader: string) => `Your Private ${TITLES[reader] ?? 'statements of this kind'} for this Account go on it by themselves, and everyone who sees it sees their rows.`

/** Whether the Document's Owner said to place this reader's statements on this Account always (TXN-25). */
const always = async (write: Writer<StatementTables>, accountId: string, personId: string, reader: string) =>
  (await write.selectFrom('statement_always').select('id').where('account_id', '=', accountId).where('person_id', '=', personId).where('reader', '=', reader).executeTakeFirst()) !== undefined

/** A read statement placed on its Account, as its Owner: or held for them when the Account is seen by others the Document is not. */
async function recorded(write: Writer<StatementTables>, source: StatementSource, rule: StatementRule, statement: Statement, today: () => string): Promise<Outcome> {
  // TXN-8: the one Account of the Owner's own or the Almirah's that its institution and identifier name; none proposes one.
  const found = await named(write, source.ownerId, statement.institution, statement.identifier)
  // Only an Account whose balance means what the statement's does: its currency, and an asset or a debt alike (review finding 9).
  const matches = found.filter((account) => account.currency === statement.currency && isDebt(account.kind) === isDebt(statement.accountKind))
  if (matches.length === 0 && found.length > 0) {
    await noted(write, source, { unread: ANOTHER_KIND })
    return { review: STATEMENT_UNREAD }
  }
  if (matches.length > 1) {
    await noted(write, source, { unread: TWO_ACCOUNTS })
    return { review: STATEMENT_UNREAD }
  }
  const account = matches[0] ?? (await propose(write, source.ownerId, statement))
  // Placed by itself only when everyone who sees the Account sees the Document too; otherwise its Owner says (TXN-25): once,
  // or always for this Account and this kind of statement.
  const alike = await write.alsoSeen('account', account.id, [{ table: 'document', id: source.documentId }])
  if (!alike && !source.placeOn.includes(account.id) && !(await always(write, account.id, source.ownerId, rule.id))) {
    await noted(write, source, { account: account.id, reader: rule.id })
    return { review: STATEMENT_PRIVATE }
  }
  const id = newId()
  await write.insert('statement', { id, capture_id: source.captureId, rule: rule.id, account_id: account.id, from_date: statement.from, to_date: statement.to, opening_minor: statement.openingMinor, closing_minor: statement.closingMinor })
  await loaded(write, source, id, rule, statement, account)
  // CAT-13: what the Member is asked about the payments it made, as after any batch of Captures.
  await questioned(write, today())
  return 'merged'
}

/** TXN-24, review finding 8: each run, a statement whose balance check waited on Review is checked once nothing holds it back. */
export const BALANCE_CHECKS_EVERY_MS = 5 * 60_000
export const balanceChecks = async (scoped: Scoped<Tables>, late: () => boolean = () => false) => {
  for (const { id } of await scoped.selectFrom('statement').select('id').where('gap_minor', 'is', null).orderBy('id').execute()) {
    // Health 2: past the run's deadline, the rest go on behind other work.
    if (late()) return 'more' as const
    await scoped.transaction((write) => checked(write, id))
  }
}

/** A statement's rows as Captures on its Account, placed; its closing balance kept; its balance checked (TXN-24, TXN-25). */
async function loaded(write: Writer<Tables>, source: StatementSource, id: string, rule: Pick<StatementRule, 'id' | 'kind'>, statement: Statement, account: Placed) {
  const rows: Readable[] = []
  const seen = new Map<string, number>()
  for (const read of statement.rows) {
    // Its words and reference with any long number masked, before anything is kept or matched (TXN-25).
    const row = { ...read, description: read.description && masked(read.description), reference: read.reference && masked(read.reference) }
    const same = [row.date, row.direction, row.amountMinor, (row.description ?? '').replace(/\s+/g, ' ').trim().toUpperCase()].join('|')
    const nth = seen.get(same) ?? 0
    seen.set(same, nth + 1)
    const fields = { institution: statement.institution, identifier: statement.identifier, accountKind: statement.accountKind, currency: statement.currency, ...row, statement: true as const, statementRow: `${same}|${nth}` }
    const capture = { id: newId(), personId: source.ownerId, fields }
    // Each row a Capture of the Document's Owner, Private, until its Transaction's Account shows it (TXN-25, APP-32).
    await write.insert('capture', {
      id: capture.id,
      kind: rule.kind,
      person_id: source.ownerId,
      private: 1,
      source: source.origin,
      raw_text: [row.date, row.description ?? '', row.direction, String(row.amountMinor)].join(' '),
      fields: JSON.stringify(fields),
      produced_by: `rule:${rule.id}`,
      document_id: source.documentId,
    })
    rows.push(capture)
  }
  const statuses = await placedRows(write, account, rows)
  for (const [n, row] of rows.entries()) await write.update('capture', row.id, { status: statuses[n]! })
  // TXN-25: its closing balance is a Balance snapshot on its last day.
  await write.insert('balance_snapshot', { id: newId(), account_id: account.id, on_date: statement.to, amount_minor: statement.closingMinor, source: 'statement' })
  // TXN-36, TXN-38: an Overdraft loan's limit and what its summary says, kept with the statement's day; the rate feeds the
  // interest Bill's estimate, as what is owed does.
  const overdraft = statement.overdraft
  if (overdraft) {
    await write.insert('account_limit', { id: newId(), account_id: account.id, on_date: statement.to, limit_minor: overdraft.limitMinor, surplus_minor: overdraft.surplusMinor, rate_bp: overdraft.rateBp, interest_minor: overdraft.interestMinor, interest_saved_minor: overdraft.interestSavedMinor, source: 'statement', snapshot_id: null })
    await estimated(write, account.id)
  }
  if (statement.dueMinor !== undefined) await statedDue(write, account.id, statement.to, statement.dueMinor)
  await checked(write, id)
}

/**
 * The Transactions on the Account that statement rows already loaded are behind, by each row's identity: read once for an
 * import, not once a row (health 5).
 */
async function loadedRows(write: Writer<Tables>, accountId: string) {
  const rows = await write
    .selectFrom('transaction_capture')
    .innerJoin('capture', 'capture.id', 'transaction_capture.capture_id')
    .innerJoin('transaction', 'transaction.id', 'transaction_capture.transaction_id')
    .select(['transaction.id', sql<string | null>`json_extract(capture.fields, '$.statementRow')`.as('identity')])
    .where('transaction.account_id', '=', accountId)
    .where('capture.kind', 'like', 'finance.statement.%')
    .orderBy('transaction.id')
    .execute()
  const byIdentity = new Map<string, string[]>()
  for (const { id, identity } of rows) if (identity) byIdentity.set(identity, [...(byIdentity.get(identity) ?? []), id])
  return byIdentity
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
async function referenced(write: Writer<Tables>, accountId: string, { reference, direction, date }: Readable['fields'], except: ReadonlySet<string>) {
  const ours = sameReference(reference)
  if (ours === null) return []
  const found = await write
    .selectFrom('transaction')
    .select('id')
    .where('account_id', '=', accountId)
    .where('direction', '=', direction)
    .where('reference', '=', ours)
    .where('on_date', '>=', shifted(date, -3))
    .where('on_date', '<=', shifted(date, 3))
    .execute()
  return found.filter((t) => !except.has(t.id))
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
  const taken = new Set<string>()
  const loaded = await loadedRows(write, account.id)
  const statuses: ('merged' | 'review')[] = []
  const fresh: { at: number; id: string; row: Readable }[] = []
  const joined = async (row: Readable, id: string) => {
    taken.add(id)
    statuses.push(await join(write, row, account, id))
  }
  for (const row of rows) {
    // The same row of an overlapping statement, already loaded, is that Transaction (review finding 5).
    const again = loaded.get(row.fields.statementRow ?? '')?.find((id) => !taken.has(id))
    if (again) {
      await joined(row, again)
      continue
    }
    const byReference = await referenced(write, account.id, row.fields, taken)
    if (byReference.length === 1) {
      await joined(row, byReference[0]!.id)
      continue
    }
    const { all } = await candidates(write, account.id, row.fields, [...taken])
    const [only] = all
    if (byReference.length === 0 && only && all.length === 1 && only.status === 'provisional' && claims.get(only.id) === 1 && daysApart(only.on_date, row.fields.date) <= 1) await joined(row, only.id)
    else if (byReference.length > 0 || all.length > 0) statuses.push(await raise(write, row, 'finance.duplicate', account))
    else {
      const id = await made(write, row, account)
      taken.add(id)
      await link(write, row.id, id)
      fresh.push({ at: statuses.length, id, row })
      statuses.push('merged')
    }
  }
  // Classified once every row is in, so a Transfer waiting for one of them sees all that could be it (review finding 6).
  for (const { at, id, row } of fresh) statuses[at] = await classify(write, id, row)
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
    const next = await write.selectFrom('statement').select('id').where('account_id', '=', account.id).where('to_date', '>', to).where('gap_minor', 'is not', null).orderBy('to_date').orderBy('id').executeTakeFirst()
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
    .executeTakeFirst()
  if (statement) await checked(write, statement.id)
}
