import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import type { AlertFields } from './parsers/alert.ts'
import type { Tables } from './schema/tables.ts'

// Captures into Transactions (TXN-10 to TXN-17): matching, merging, undoing a merge, and the Review items they raise.

/**
 * What a Finance Review item asks a Member (APP-11): which Account an alert that names none is about (TXN-9); which of two
 * Accounts it names (TXN-8); which Transaction a suspected duplicate is (TXN-12); or only to look at an alert whose amount
 * or date could not be read.
 */
export const reviewKinds = ['finance.no-account', 'finance.two-accounts', 'finance.duplicate', 'finance.unreadable'] as const
export type ReviewKind = (typeof reviewKinds)[number]

/** An Account as merging needs it: its Owner, a Person's id or null for the Almirah. */
export interface Placed {
  id: string
  owner_id: string | null
}

/** A Capture whose amount and date were read: one that can become a Transaction. `personId` is its inbox's, null once handed to the Almirah. */
export interface Readable {
  id: string
  personId: string | null
  fields: AlertFields & { amountMinor: number; date: string }
}

/** A reference as banks write it, without spaces, hyphens or case, so one reference written two ways is one (TXN-10). */
export const sameReference = (reference: string | null) => reference?.replace(/[ -]/g, '').toUpperCase() || null

/** TXN-17: the card's holder when one is named; else the Account's Owner when that is a Person; else the Member whose inbox it came from. */
export const spenderOf = (holderId: string | null, ownerId: string | null, inboxPersonId: string | null) => holderId ?? ownerId ?? inboxPersonId

/** The Person the Capture's identifier names as its holder on this Account, if any (TXN-3). */
async function holderOf(write: Writer<Tables>, accountId: string, { identifier }: AlertFields) {
  if (!identifier) return null
  const row = await write
    .selectFrom('account_identifier')
    .select('holder_id')
    .where('account_id', '=', accountId)
    .where('type', '=', identifier.type)
    .where('value', '=', identifier.value)
    .where('holder_id', 'is not', null)
    .executeTakeFirst()
  return row?.holder_id ?? null
}

/** TXN-17, the same however a Capture was placed: by routing, by a Review decision, by undoing a merge, or by confirming its Account. */
const spenderFor = async (write: Writer<Tables>, account: Placed, capture: { personId: string | null; fields: AlertFields }) =>
  spenderOf(await holderOf(write, account.id, capture.fields), account.owner_id, capture.personId)

/**
 * Raises a Review item about a Capture (APP-12, ADR 0003). About an Account, as a suspected duplicate is: for the Account's
 * Owner, or for any Full Member when the Almirah owns it; while it waits, the Capture is seen as the Account is. About no
 * Account yet: for the Member whose inbox the Capture came from.
 */
export async function raise(write: Writer<Tables>, capture: { id: string; personId: string | null }, kind: ReviewKind, account?: Placed) {
  if (account) await write.insert('capture_account', { id: newId(), capture_id: capture.id, account_id: account.id })
  await write.insert('review_item', { id: newId(), capture_id: capture.id, person_id: account ? account.owner_id : capture.personId, kind })
  await write.update('capture', capture.id, { status: 'review' })
  return 'review' as const
}

const DAY = 24 * 60 * 60_000
/** A `YYYY-MM-DD` day moved by some days, counted in UTC so the device's time zone never matters. */
const shifted = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)

/** What a Capture or a Transaction is matched on (TXN-10). */
type Matched = Pick<AlertFields, 'direction' | 'reference'> & { amountMinor: number; date: string }

/**
 * TXN-10: the Transactions on an Account a payment may be: the same amount and direction, within three days, and no
 * different reference. `strong` carry its reference; the others lack one on one side or the other, so nothing settles it.
 * `except` leaves out Transactions, such as the one a Capture is already behind.
 */
export async function candidates(write: Writer<Tables>, accountId: string, { amountMinor, direction, date, reference }: Matched, except: readonly string[] = []) {
  const ours = sameReference(reference)
  const all = await write
    .selectFrom('transaction')
    .select(['id', 'account_id', 'on_date', 'amount_minor', 'currency', 'direction', 'description', 'reference', 'spender_id', 'notes', 'member_set'])
    .where('account_id', '=', accountId)
    .where('amount_minor', '=', amountMinor)
    .where('direction', '=', direction)
    .where('on_date', '>=', shifted(date, -3))
    .where('on_date', '<=', shifted(date, 3))
    .$if(ours !== null, (query) => query.where((eb) => eb.or([eb('reference', 'is', null), eb('reference', '=', ours)])))
    .$if(except.length > 0, (query) => query.where('id', 'not in', except))
    .orderBy('on_date')
    .orderBy('id')
    .execute()
  return { all, strong: all.filter((t) => ours !== null && t.reference === ours) }
}

/**
 * A Capture on its Account (TXN-10 to TXN-12): it joins the one Transaction with its reference; a match that no reference
 * settles, or several, is a suspected duplicate for Review; with no match it is a new provisional Transaction.
 */
export async function place(write: Writer<Tables>, capture: Readable, account: Placed): Promise<'merged' | 'review'> {
  const { all, strong } = await candidates(write, account.id, capture.fields)
  if (strong.length === 1) return join(write, capture, account, strong[0]!.id)
  if (all.length > 0) return raise(write, capture, 'finance.duplicate', account)
  await link(write, capture.id, await made(write, capture, account))
  return 'merged'
}

/**
 * A Capture joins a Transaction (TXN-10): the Transaction takes its reference when it had none, and a holder it names as the
 * Spender (TXN-17), unless a Member set the Spender (TXN-14).
 */
export async function join(write: Writer<Tables>, capture: Readable, account: Placed, transactionId: string) {
  const transaction = await write.selectFrom('transaction').select(['reference', 'member_set']).where('id', '=', transactionId).executeTakeFirstOrThrow()
  const reference = sameReference(capture.fields.reference)
  const holder = await holderOf(write, account.id, capture.fields)
  const memberSet: string[] = JSON.parse(transaction.member_set)
  const changes = { ...(transaction.reference === null && reference !== null && { reference }), ...(holder !== null && !memberSet.includes('spender_id') && { spender_id: holder }) }
  if (Object.keys(changes).length) await write.update('transaction', transactionId, changes)
  await link(write, capture.id, transactionId)
  return 'merged' as const
}

export const link = (write: Writer<Tables>, captureId: string, transactionId: string) => write.insert('transaction_capture', { id: newId(), transaction_id: transactionId, capture_id: captureId })

/** A new provisional Transaction from a Capture (TXN-13, TXN-16): returns its id. */
export async function made(write: Writer<Tables>, capture: Readable, account: Placed) {
  const { fields } = capture
  const id = newId()
  await write.insert('transaction', {
    id,
    account_id: account.id,
    on_date: fields.date,
    amount_minor: fields.amountMinor,
    currency: fields.currency,
    direction: fields.direction,
    description: fields.description,
    reference: sameReference(fields.reference),
    spender_id: await spenderFor(write, account, capture),
    status: 'provisional',
  })
  return id
}

/** TXN-14: the columns of a Transaction a Member has set. */
export async function memberSet(write: Writer<Tables>, transactionId: string): Promise<string[]> {
  const row = await write.selectFrom('transaction').select('member_set').where('id', '=', transactionId).executeTakeFirst()
  return row ? JSON.parse(row.member_set) : []
}
