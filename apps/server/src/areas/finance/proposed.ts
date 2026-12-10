import type { Capturing, NewCapture, ReviewTables } from '../../core/core.ts'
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
async function raise(write: Writer<Tables>, capture: { id: string; personId: string }, kind: ReviewKind) {
  await write.insert('review_item', { id: newId(), capture_id: capture.id, person_id: capture.personId, kind })
  return 'review' as const
}

/** TXN-17: the card's holder when one is named; else the Account's Owner when that is a Person; else the Member whose inbox it came from. */
export const spenderOf = (holderId: string | null, ownerId: string | null, inboxPersonId: string) => holderId ?? ownerId ?? inboxPersonId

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
type Readable = NewCapture<AlertFields & { amountMinor: number; date: string }>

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
 * More than one match is a suspected duplicate, for Review (TXN-12).
 */
async function place(write: Writer<Tables>, capture: Readable, account: { id: string; owner_id: string | null; holder_id: string | null }): Promise<'merged' | 'review'> {
  const { fields } = capture
  const found = await joinable(write, account.id, fields)
  if (found.length > 1) return raise(write, capture, 'finance.duplicate')
  let transactionId = found[0]?.id
  if (!transactionId) {
    transactionId = newId()
    await write.insert('transaction', {
      id: transactionId,
      account_id: account.id,
      on_date: fields.date,
      amount_minor: fields.amountMinor,
      currency: fields.currency,
      direction: fields.direction,
      description: fields.description,
      reference: fields.reference,
      spender_id: spenderOf(account.holder_id, account.owner_id, capture.personId),
      status: 'provisional',
    })
  }
  await write.insert('transaction_capture', { id: newId(), transaction_id: transactionId, capture_id: capture.id })
  return 'merged'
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
