import { settled, type Capturing, type NewCapture, type ReviewTables } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import type { AlertFields, Identifier } from './parsers/alert.ts'
import { rules } from './parsers/index.ts'
import type { FinanceTables } from './schema/tables.ts'

// Finance's tables, the People it names, and the Captures and Review items it reads and raises.
export type Tables = FinanceTables & ReviewTables & { person: { id: string } }

/**
 * What a Finance Review item asks a Member (APP-11): which Account an alert that names none is about (TXN-9); which of two
 * Accounts it names (TXN-8); which Transaction a suspected duplicate is (TXN-12); or only to look at an alert whose amount
 * or date could not be read.
 */
export const reviewKinds = ['finance.no-account', 'finance.two-accounts', 'finance.duplicate', 'finance.unreadable'] as const
export type ReviewKind = (typeof reviewKinds)[number]

/** Raises a Review item about the Capture, for the Member whose inbox it came from, who alone sees it (APP-12). */
async function raise(write: Writer<Tables>, capture: { id: string; personId: string | null }, kind: ReviewKind) {
  await write.insert('review_item', { id: newId(), capture_id: capture.id, person_id: capture.personId, kind })
  return 'review' as const
}

/** TXN-17: the card's holder when one is named; else the Account's Owner when that is a Person; else the Member whose inbox it came from. */
export const spenderOf = (holderId: string | null, ownerId: string | null, inboxPersonId: string | null) => holderId ?? ownerId ?? inboxPersonId

/**
 * TXN-6, TXN-7: a new Account for an institution and identifier the Member's Accounts do not have, held for that Member alone:
 * they own it, and it is Private, until they confirm it.
 */
async function propose(capture: NewCapture<AlertFields & { identifier: Identifier }>, write: Writer<Tables>) {
  const { institution, identifier, accountKind, currency } = capture.fields
  const id = newId()
  await write.insert('account', { id, name: `${institution} ending ${identifier.value}`, kind: accountKind, institution, currency, owner_id: capture.personId, private: 1, in_totals: 1, proposed_for: capture.personId })
  await write.insert('account_identifier', { id: newId(), account_id: id, type: identifier.type, value: identifier.value })
  return { id, owner_id: capture.personId, holder_id: null }
}

/**
 * Finance's Captures (ADR 0009): each becomes a provisional Transaction on the one Account its institution and identifier name,
 * among the inbox's Member's own and the Almirah's: another Member's Account is never a match, however visible (TXN-8).
 * Two matches go to Review; none proposes an Account (TXN-6). It joins an earlier Transaction it matches (TXN-10).
 */
export const capturing: Capturing<AlertFields, Tables> = {
  area: 'finance',
  rules,
  async route(capture, write) {
    const { fields } = capture
    const { identifier } = fields
    // TXN-9: an alert that names no account waits for a Member to pick one; one whose amount or date could not be read, for them to look at.
    const { amountMinor, date } = fields
    if (amountMinor === null || date === null) return raise(write, capture, 'finance.unreadable')
    if (!identifier) return raise(write, capture, 'finance.no-account')
    const matches = await write
      .selectFrom('account_identifier')
      .innerJoin('account', 'account.id', 'account_identifier.account_id')
      .select(['account.id', 'account.owner_id', 'account_identifier.holder_id'])
      .distinct()
      .where('account.institution', '=', fields.institution)
      .where('account_identifier.type', '=', identifier.type)
      .where('account_identifier.value', '=', identifier.value)
      .where((eb) => eb.or([eb('account.owner_id', '=', capture.personId), eb('account.owner_id', 'is', null)]))
      .execute()
    if (matches.length > 1) return raise(write, capture, 'finance.two-accounts')
    const account = matches[0] ?? (await propose({ ...capture, fields: { ...fields, identifier } }, write))
    return place(write, { ...capture, fields: { ...fields, amountMinor, date } }, account)
  },
}

const DAY = 24 * 60 * 60_000
/** A `YYYY-MM-DD` day moved by some days. */
const shifted = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10)

/** A Capture whose amount and date were read: one that can become a Transaction. */
type Readable = Omit<NewCapture<AlertFields & { amountMinor: number; date: string }>, 'kind' | 'personId'> & { personId: string | null }

/**
 * TXN-10, TXN-11: the Transactions a Capture would join, whatever Source it came from: on the same Account, of the same amount
 * and direction, dated within three days of it, and with the same reference when both carry one.
 */
const joinable = (write: Writer<Tables>, accountId: string, { amountMinor, direction, date, reference }: Readable['fields']) =>
  write
    .selectFrom('transaction')
    .select(['id', 'member_set'])
    .where('account_id', '=', accountId)
    .where('amount_minor', '=', amountMinor)
    .where('direction', '=', direction)
    .where('on_date', '>=', shifted(date, -3))
    .where('on_date', '<=', shifted(date, 3))
    .$if(reference !== null, (query) => query.where((eb) => eb.or([eb('reference', 'is', null), eb('reference', '=', reference)])))
    .execute()

/**
 * A Capture on its Account: it joins the one Transaction it matches (TXN-10), or makes a new provisional one.
 * More than one match is a suspected duplicate, for Review (TXN-12). `chosen` is a Member's decision: that Transaction, or (null) a new one.
 */
async function place(write: Writer<Tables>, capture: Readable, account: { id: string; owner_id: string | null; holder_id: string | null }, chosen?: string | null): Promise<'merged' | 'review'> {
  const { fields } = capture
  const found = chosen === undefined ? (await joinable(write, account.id, fields)).map((t) => t.id) : chosen === null ? [] : [chosen]
  if (found.length > 1) return raise(write, capture, 'finance.duplicate')
  const transactionId = found[0] ?? (await made(write, capture, account))
  // TXN-17: a card's holder named by a later Capture is the Spender, unless a Member has set one (TXN-14).
  if (found[0] && account.holder_id && !(await memberSet(write, transactionId)).includes('spender_id')) await write.update('transaction', transactionId, { spender_id: account.holder_id })
  await write.insert('transaction_capture', { id: newId(), transaction_id: transactionId, capture_id: capture.id })
  return 'merged'
}

/** A new provisional Transaction from a Capture (TXN-13, TXN-16): returns its id. */
async function made(write: Writer<Tables>, { personId, fields }: Readable, account: { id: string; owner_id: string | null; holder_id: string | null }) {
  const id = newId()
  await write.insert('transaction', {
    id,
    account_id: account.id,
    on_date: fields.date,
    amount_minor: fields.amountMinor,
    currency: fields.currency,
    direction: fields.direction,
    description: fields.description,
    reference: fields.reference,
    spender_id: spenderOf(account.holder_id, account.owner_id, personId),
    status: 'provisional',
  })
  return id
}

/** TXN-14: the columns of a Transaction a Member has set. */
export async function memberSet(write: Writer<Tables>, transactionId: string): Promise<string[]> {
  const row = await write.selectFrom('transaction').select('member_set').where('id', '=', transactionId).executeTakeFirst()
  return row ? JSON.parse(row.member_set) : []
}

/**
 * TXN-15: undoes a merge. The chosen Capture leaves its Transaction for a new one of its own, made from its fields alone.
 * A string says why not; undefined when the Viewer can see no such Transaction.
 */
export async function split(write: Writer<Tables>, transactionId: string, captureId: string): Promise<string | undefined | { id: string }> {
  const transaction = await write.selectFrom('transaction').innerJoin('account', 'account.id', 'transaction.account_id').select(['transaction.id', 'account.id as account_id', 'account.owner_id']).where('transaction.id', '=', transactionId).executeTakeFirst()
  if (!transaction) return undefined
  const links = await write.selectFrom('transaction_capture').innerJoin('capture', 'capture.id', 'transaction_capture.capture_id').select(['transaction_capture.id', 'capture.id as capture_id', 'capture.person_id', 'capture.fields']).where('transaction_capture.transaction_id', '=', transactionId).execute()
  const link = links.find((l) => l.capture_id === captureId)
  if (!link) return 'That Capture is not behind this Transaction.'
  if (links.length < 2) return 'This is the only Capture behind the Transaction, so there is no merge to undo.'
  const fields: AlertFields | null = link.fields === null ? null : JSON.parse(link.fields)
  if (!fields || fields.amountMinor === null || fields.date === null) return 'That Capture has no amount or date to make a Transaction from.'
  // The inbox's Member, or, once the Capture was handed to the Almirah, the Account's Owner (TXN-17).
  const id = await made(write, { id: captureId, personId: link.person_id ?? transaction.owner_id, fields: { ...fields, amountMinor: fields.amountMinor, date: fields.date } }, { id: transaction.account_id, owner_id: transaction.owner_id, holder_id: null })
  await write.update('transaction_capture', link.id, { transaction_id: id })
  return { id }
}

/** A proposed Account the Viewer may confirm: one held for them, as no other can be seen (TXN-7, TXN-8). */
export const proposal = (write: Writer<Tables>, id: string) => write.selectFrom('account').select(['id', 'institution']).where('id', '=', id).where('proposed_for', 'is not', null).executeTakeFirst()

/**
 * Once a proposed Account is confirmed as `account`, or its Transactions moved into it: each Transaction's Spender follows
 * the Account's Owner (TXN-17). The Captures behind them follow the Account by its declaration.
 */
export async function settle(write: Writer<Tables>, account: { id: string; owner_id: string | null }, from: string) {
  for (const { id, spender_id } of await write.selectFrom('transaction').select(['id', 'spender_id']).where('account_id', '=', from).execute()) {
    // Before, the Owner was the inbox's Member, so the Spender was too: only a Person as Owner changes it.
    await write.update('transaction', id, { account_id: account.id, spender_id: account.owner_id ?? spender_id })
  }
}

/** The Accounts a Capture of this Member's may go to: their own and the Almirah's, confirmed; or those its identifier names (TXN-8). */
const routable = (write: Writer<Tables>, personId: string) =>
  write
    .selectFrom('account')
    .select(['account.id', 'account.name', 'account.owner_id'])
    .where('account.proposed_for', 'is', null)
    .where((eb) => eb.or([eb('account.owner_id', '=', personId), eb('account.owner_id', 'is', null)]))
    .orderBy('account.id')

/** A Member's Finance Review item, with the fields of its Capture; undefined when they have no such item. */
async function itemOf(write: Writer<Tables>, id: string) {
  const item = await write
    .selectFrom('review_item')
    .innerJoin('capture', 'capture.id', 'review_item.capture_id')
    .select(['review_item.id', 'review_item.capture_id', 'review_item.kind', 'capture.fields'])
    .where('review_item.id', '=', id)
    .executeTakeFirst()
  const kind = reviewKinds.find((known) => known === item?.kind)
  if (!item || !kind || item.fields === null) return undefined
  const fields: AlertFields = JSON.parse(item.fields)
  return { ...item, kind, fields }
}

/**
 * What a Member is shown to decide an item (APP-14): the alert as read; the Accounts it may go to; and the Transactions it
 * may be (TXN-12), on the Accounts its identifier names, or on any of those Accounts when it names none.
 */
export async function reviewView(write: Writer<Tables>, personId: string, id: string) {
  const item = await itemOf(write, id)
  if (!item) return undefined
  const { fields } = item
  const accounts = await routable(write, personId).execute()
  const { amountMinor, date } = fields
  const candidates = []
  if (item.kind === 'finance.duplicate' && amountMinor !== null && date !== null) {
    for (const account of await matching(write, personId, fields).execute()) {
      for (const { id } of await joinable(write, account.id, { ...fields, amountMinor, date })) {
        const t = await write.selectFrom('transaction').select(['id', 'account_id', 'on_date', 'amount_minor', 'currency', 'direction', 'description']).where('id', '=', id).executeTakeFirstOrThrow()
        candidates.push({ id: t.id, accountId: t.account_id, date: t.on_date, amountMinor: t.amount_minor, currency: t.currency, direction: t.direction, description: t.description })
      }
    }
  }
  return { id: item.id, kind: item.kind, fields, accounts: accounts.map(({ id, name }) => ({ id, name })), candidates }
}

/** The Accounts a Capture's identifier names among a Member's own and the Almirah's; with no identifier, all of those. */
const matching = (write: Writer<Tables>, personId: string, fields: AlertFields) => {
  const { identifier } = fields
  if (!identifier) return routable(write, personId)
  return routable(write, personId)
    .where('account.institution', '=', fields.institution)
    .where('account.id', 'in', write.selectFrom('account_identifier').select('account_id').where('type', '=', identifier.type).where('value', '=', identifier.value))
}

/** A Member's decision on a Finance Review item: the Account, and the Transaction it joins; null for a new one; left out for TXN-10 to decide. */
export interface Decision {
  accountId: string
  transactionId?: string | null
}

/** Carries out a Member's decision on one of their Finance Review items (APP-14). It may raise a new item, for a suspected duplicate. */
export async function decide(write: Writer<Tables>, personId: string, id: string, decision: Decision): Promise<{ refused: 400 | 404; error: string } | { ok: 'merged' | 'review' }> {
  const item = await itemOf(write, id)
  if (!item) return { refused: 404, error: 'There is no Review item of yours with that id.' }
  const { amountMinor, date } = item.fields
  if (amountMinor === null || date === null) return { refused: 400, error: "This alert's amount or date could not be read, so it can only be dismissed." }
  const account = await routable(write, personId).where('account.id', '=', decision.accountId).executeTakeFirst()
  if (!account) return { refused: 400, error: "There is no Account of yours or the Almirah's with that id." }
  const capture = { id: item.capture_id, personId, fields: { ...item.fields, amountMinor, date } }
  const { transactionId } = decision
  if (typeof transactionId === 'string' && !(await joinable(write, account.id, capture.fields)).some((t) => t.id === transactionId)) {
    return { refused: 400, error: 'That Transaction is not one this alert could be.' }
  }
  const status = await place(write, capture, { ...account, holder_id: null }, transactionId)
  await settled(write, item, status)
  return { ok: status }
}
