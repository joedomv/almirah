import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { shifted, type AlertFields } from './parsers/alert.ts'
import type { Tables } from './schema/tables.ts'
import { estimated, handedOn, paying, suggestedBy } from './bills.ts'
import { categorise, named } from './categorising.ts'
import { refund } from './refunds.ts'
import { pair, reopened, seenAlike, transferOf } from './transfers.ts'
import { masked } from './statements/statement.ts'

// Captures into Transactions (TXN-10 to TXN-17): matching, merging, undoing a merge, and the Review items they raise.

/**
 * What a Finance Review item asks a Member (APP-11): which Account an alert that names none is about (TXN-9); which of two
 * Accounts it names (TXN-8); which Transaction a suspected duplicate is (TXN-12); which Transaction is the other side of a
 * Transfer, when more than one could be (TXN-18); which purchase a credit refunds, when that is not clear (TXN-22); whether a
 * large Transaction's suggested Category is right (CAT-10); what payments to people were for (CAT-13); which Bill's Cycle a payment paid, when it could be several (CAT-24); or only to look at an alert whose amount
 * or date could not be read, a statement that could not be loaded (TXN-27), an Account whose balance does not add up (TXN-24), or whether a Private
 * statement may go on an Account others see (TXN-25).
 */
export const reviewKinds = ['finance.no-account', 'finance.two-accounts', 'finance.duplicate', 'finance.transfer', 'finance.refund', 'finance.category', 'finance.bill-payment', 'finance.payee-question', 'finance.unreadable', 'finance.balance-gap'] as const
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
// A long number in it keeps only its last four digits, as a statement keeps it (TXN-25), so the two still compare equal.
export const sameReference = (reference: string | null) => (reference && masked(reference.replace(/[ -]/g, '').toUpperCase())) || null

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
    .select(['id', 'account_id', 'on_date', 'amount_minor', 'currency', 'direction', 'description', 'reference', 'spender_id', 'notes', 'refund_of', 'payee_id', 'category_id', 'member_set', 'status'])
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
  const id = await made(write, capture, account)
  await link(write, capture.id, id)
  return classify(write, id, capture)
}

/**
 * A Capture joins a Transaction (TXN-10): the Transaction takes its reference when it had none, and a holder it names as the
 * Spender (TXN-17), unless a Member set the Spender (TXN-14).
 */
export async function join(write: Writer<Tables>, capture: Readable, account: Placed, transactionId: string) {
  const transaction = await write.selectFrom('transaction').select(['reference', 'member_set', 'on_date', 'amount_minor']).where('id', '=', transactionId).executeTakeFirstOrThrow()
  const reference = sameReference(capture.fields.reference)
  const holder = await holderOf(write, account.id, capture.fields)
  const memberSet: string[] = JSON.parse(transaction.member_set)
  const changes = { ...(transaction.reference === null && reference !== null && { reference }), ...(holder !== null && !memberSet.includes('spender_id') && { spender_id: holder }) }
  // TXN-13: a statement row confirms it, and its amount and date replace the alert's.
  const confirmed = capture.fields.statement && { status: 'confirmed' as const, on_date: capture.fields.date, amount_minor: capture.fields.amountMinor }
  if (Object.keys(changes).length || confirmed) await write.update('transaction', transactionId, { ...changes, ...confirmed })
  await link(write, capture.id, transactionId)
  // A statement that moved its day or amount takes away the evidence a rule-made Transfer or a code-made refund stood on.
  const moved = confirmed && (confirmed.on_date !== transaction.on_date || confirmed.amount_minor !== transaction.amount_minor) ? await loosened(write, transactionId) : []
  // This Capture's Member may see an Account the Transaction's first Member could not: they may pair it (TXN-18).
  const status = await classify(write, transactionId, capture)
  for (const id of moved) await classify(write, id)
  return status
}

/**
 * TXN-18, TXN-22: a Transaction whose amount, date or Captures changed loses the links code made on that evidence: a Transfer
 * the rule paired, a refund code linked it to, and refunds code linked to it. A link a Member made is never undone (TXN-14).
 * Returns the other Transactions freed, for the caller to classify again with it; Cycles they paid are matched again then (CAT-24).
 */
async function loosened(write: Writer<Tables>, transactionId: string) {
  const freed = new Set((await reopened(write, transactionId)).filter((id) => id !== transactionId))
  const codeMade = (row: { member_set: string; refund_of: string | null }) => {
    const set: string[] = JSON.parse(row.member_set)
    return row.refund_of !== null && !set.includes('refund_of')
  }
  const own = await write.selectFrom('transaction').select(['member_set', 'refund_of']).where('id', '=', transactionId).executeTakeFirst()
  if (own && codeMade(own)) {
    freed.add(own.refund_of!)
    await write.update('transaction', transactionId, { refund_of: null })
  }
  for (const credit of await write.selectFrom('transaction').select(['id', 'member_set', 'refund_of']).where('refund_of', '=', transactionId).execute()) {
    if (!codeMade(credit)) continue
    freed.add(credit.id)
    await write.update('transaction', credit.id, { refund_of: null })
  }
  return [...freed]
}

/**
 * What a Transaction is, once a Capture is placed on it or it changed (placed, split, merged, its Account confirmed): one
 * side of a Transfer (TXN-18), else perhaps a refund (TXN-22). When the evidence cannot settle it, the Capture it was placed
 * from (or its first) waits in Review, once. Returns the status for that Capture.
 */
export async function classify(write: Writer<Tables>, transactionId: string, capture?: { id: string; personId: string | null }): Promise<'merged' | 'review'> {
  const about = capture ?? (await capturesBehind(write, transactionId))[0]
  // Its Payee first: a refund is from the Payee a purchase went to (CAT-1, TXN-22).
  await named(write, transactionId)
  const paired = await pair(write, transactionId)
  // Final review, privacy 6: waiting on the question shows on the Transaction to all who see it, when that reveals nothing
  // Private; the trigger `transfer_answered` clears it when the question goes.
  const waiting = paired === 'ambiguous' && (await seenAlike(write, transactionId)) ? 1 : 0
  const was = await write.selectFrom('transaction').select('transfer_waiting').where('id', '=', transactionId).executeTakeFirst()
  if (was && was.transfer_waiting !== waiting) await write.update('transaction', transactionId, { transfer_waiting: waiting })
  // Until a Member says whether it is a Transfer, it gets no Category, nor a suggestion (acceptance 11).
  if (paired === 'ambiguous') {
    // What is owed on a loan changed whatever the answer will be: its interest is estimated again (CAT-29).
    const t = await write.selectFrom('transaction').select('account_id').where('id', '=', transactionId).executeTakeFirst()
    if (t) await estimated(write, t.account_id)
    return about ? ask(write, about, 'finance.transfer') : 'merged'
  }
  // A credit that is no Transfer may give back what the Account paid someone (TXN-22).
  const refunded = paired === 'none' ? await refund(write, transactionId) : 'none'
  const status = await categorised(write, transactionId, refunded === 'review' && about ? await ask(write, about, 'finance.refund') : 'merged', about)
  // CAT-24: the Cycle it pays, if any, or which one a Member says when it could pay several; CAT-17: the Bill its instruction suggests.
  const billed = await paying(write, transactionId)
  await suggestedBy(write, transactionId)
  return billed === 'ambiguous' && about ? ask(write, about, 'finance.bill-payment') : status
}

/** CAT-7 to CAT-10: its Category is chosen again; a large suggestion waits in Review, once. Returns the status for its Capture. */
export async function categorised(write: Writer<Tables>, transactionId: string, status: 'merged' | 'review' = 'merged', about?: { id: string; personId: string | null }) {
  const large = await categorise(write, transactionId)
  const capture = about ?? (large ? (await capturesBehind(write, transactionId))[0] : undefined)
  // For its inbox's Member when they are the one writing; otherwise for whoever sees it (a job running as another Member).
  return large && capture ? ask(write, { id: capture.id, personId: capture.personId === write.viewer.personId ? capture.personId : null }, 'finance.category') : status
}

/** TXN-18: Transactions whose evidence changed: the pairs the rule made on them go, and they and their old other sides are classified again. */
async function reclassify(write: Writer<Tables>, transactionIds: readonly string[]) {
  const again = new Set(transactionIds)
  for (const id of transactionIds) for (const side of await loosened(write, id)) again.add(side)
  for (const id of again) await classify(write, id)
}

/** A Review item about a Capture, unless one of that kind waits for it already. */
async function ask(write: Writer<Tables>, capture: { id: string; personId: string | null }, kind: ReviewKind) {
  if (await write.selectFrom('review_item').select('id').where('capture_id', '=', capture.id).where('kind', '=', kind).executeTakeFirst()) return 'review' as const
  return raise(write, capture, kind)
}

export const link = (write: Writer<Tables>, captureId: string, transactionId: string) => write.insert('transaction_capture', { id: newId(), transaction_id: transactionId, capture_id: captureId })

/** A new Transaction from a Capture (TXN-13, TXN-16): provisional from an alert, confirmed from a statement row. Returns its id. */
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
    // TXN-28: a statement row with no alert before it is confirmed at once.
    status: fields.statement ? 'confirmed' : 'provisional',
  })
  return id
}

/** TXN-14: the columns of a Transaction a Member has set. */
export async function memberSet(write: Writer<Tables>, transactionId: string): Promise<string[]> {
  const row = await write.selectFrom('transaction').select('member_set').where('id', '=', transactionId).executeTakeFirst()
  return row ? JSON.parse(row.member_set) : []
}

/** The Captures behind a Transaction, oldest link first, with the fields each was read with. */
async function capturesBehind(write: Writer<Tables>, transactionId: string) {
  const rows = await write
    .selectFrom('transaction_capture')
    .innerJoin('capture', 'capture.id', 'transaction_capture.capture_id')
    .select(['transaction_capture.id as link', 'capture.id', 'capture.person_id', 'capture.fields'])
    .where('transaction_capture.transaction_id', '=', transactionId)
    .orderBy('transaction_capture.id')
    .execute()
  return rows.map((row) => ({ link: row.link, id: row.id, personId: row.person_id, fields: row.fields === null ? null : readable(JSON.parse(row.fields)) }))
}

/** Fields that can make a Transaction: an amount and a date were read. */
const readable = (fields: AlertFields): Readable['fields'] | null => {
  const { amountMinor, date } = fields
  return amountMinor === null || date === null ? null : { ...fields, amountMinor, date }
}

/**
 * What the Captures behind a Transaction say, after one has left it (TXN-15): the first one's amount, date and other side,
 * the reference any of them carries (TXN-10), and its Spender (TXN-17), unless a Member set the Spender (TXN-14).
 */
async function rederive(write: Writer<Tables>, transactionId: string, account: Placed) {
  const behind = await capturesBehind(write, transactionId)
  // A statement row still behind it wins on amount and date, and keeps it confirmed (TXN-13).
  const first = behind.find((capture) => capture.fields?.statement) ?? behind.find((capture) => capture.fields !== null)
  if (!first?.fields) return
  const { fields } = first
  const reference = behind.map((capture) => sameReference(capture.fields?.reference ?? null)).find((r) => r !== null) ?? null
  const set = await memberSet(write, transactionId)
  const keepSpender = set.includes('spender_id')
  await write.update('transaction', transactionId, {
    on_date: fields.date,
    amount_minor: fields.amountMinor,
    currency: fields.currency,
    direction: fields.direction,
    description: fields.description,
    reference,
    status: fields.statement ? 'confirmed' : 'provisional',
    ...(!keepSpender && { spender_id: await spenderFor(write, account, { personId: first.personId, fields }) }),
    // Its other side may have changed: its Payee is found again when it is classified (CAT-2), unless a Member set it.
    ...(!set.includes('payee_id') && { payee_id: null }),
  })
}

/**
 * TXN-15: undoes a merge. The chosen Capture leaves its Transaction for a new one of its own, made from its fields alone,
 * and the Transaction is worked out again from the Captures still behind it. A string says why not; undefined when the
 * Viewer can see no such Transaction.
 */
export async function split(write: Writer<Tables>, transactionId: string, captureId: string): Promise<string | undefined | { id: string }> {
  const transaction = await write.selectFrom('transaction').innerJoin('account', 'account.id', 'transaction.account_id').select(['account.id', 'account.owner_id']).where('transaction.id', '=', transactionId).executeTakeFirst()
  if (!transaction) return undefined
  const account: Placed = { id: transaction.id, owner_id: transaction.owner_id }
  const behind = await capturesBehind(write, transactionId)
  const leaving = behind.find((capture) => capture.id === captureId)
  if (!leaving) return 'That Capture is not behind this Transaction.'
  if (behind.length < 2) return 'This is the only Capture behind the Transaction, so there is no merge to undo.'
  if (!leaving.fields) return 'That Capture has no amount or date to make a Transaction from.'
  const id = await made(write, { id: captureId, personId: leaving.personId, fields: leaving.fields }, account)
  await write.update('transaction_capture', leaving.link, { transaction_id: id })
  await rederive(write, transactionId, account)
  // Its amount or date may have changed: a pair the rule made on it is worked out again, with the new one (TXN-18).
  await reclassify(write, [transactionId, id])
  return { id }
}

/**
 * A Transaction now on `account`, its Owner perhaps new (TXN-8): its Spender is worked out again from its first Capture
 * (TXN-17), unless a Member set it (TXN-14).
 */
export async function respend(write: Writer<Tables>, transactionId: string, account: Placed) {
  if ((await memberSet(write, transactionId)).includes('spender_id')) return
  const first = (await capturesBehind(write, transactionId)).find((capture) => capture.fields !== null)
  if (first?.fields) await write.update('transaction', transactionId, { spender_id: await spenderFor(write, account, { personId: first.personId, fields: first.fields }) })
}

/** A Transaction as merging two of them needs it. */
type Whole = Pick<Tables['transaction'], 'id' | 'reference' | 'spender_id' | 'notes' | 'refund_of' | 'payee_id' | 'category_id'> & { member_set: string }

// What a Member may set that two Transactions can disagree on (TXN-14), Payee and Category included (review finding 3). A Transfer
// link lives in its own record: the one Transaction absorbed hands its Transfer on when the other has none.
const EDITABLE = ['spender_id', 'notes', 'refund_of', 'payee_id', 'category_id'] as const

/** Two Transactions disagree when a Member set the same field on both, to different values (TXN-14). */
export function disagree(one: Whole, other: Whole) {
  const [a, b]: string[][] = [JSON.parse(one.member_set), JSON.parse(other.member_set)]
  return EDITABLE.some((column) => a.includes(column) && b.includes(column) && one[column] !== other[column])
}

/**
 * Two Transactions are one payment (TXN-8, TXN-12): `from`'s Captures move to `into`, which keeps what a Member set on
 * either (TXN-14) and takes a reference it lacked; `from` goes. Callers check first that they do not disagree.
 */
export async function absorb(write: Writer<Tables>, from: Whole, into: Whole) {
  const moving = await capturesBehind(write, from.id)
  for (const { link } of moving) await write.update('transaction_capture', link, { transaction_id: into.id })
  // A statement row among them confirms the one payment both now are, with its amount and day (TXN-13).
  const row = moving.find((capture) => capture.fields?.statement)?.fields
  const [mine, theirs]: string[][] = [JSON.parse(into.member_set), JSON.parse(from.member_set)]
  const taken = EDITABLE.filter((column) => theirs.includes(column) && !mine.includes(column))
  await write.update('transaction', into.id, {
    ...(into.reference === null && { reference: from.reference }),
    ...(taken.includes('spender_id') && { spender_id: from.spender_id }),
    ...(taken.includes('notes') && { notes: from.notes }),
    ...(taken.includes('refund_of') && { refund_of: from.refund_of }),
    ...(taken.includes('payee_id') && { payee_id: from.payee_id }),
    // A Member's Category is never a suggestion (CAT-8).
    ...(taken.includes('category_id') && { category_id: from.category_id, category_suggested: 0 }),
    member_set: JSON.stringify([...mine, ...taken]),
    ...(row && { status: 'confirmed' as const, on_date: row.date, amount_minor: row.amountMinor }),
  })
  const pair = await transferOf(write, from.id)
  if (pair && !(await transferOf(write, into.id))) await write.update('transfer', pair.id, pair.debit_id === from.id ? { debit_id: into.id } : { credit_id: into.id })
  // A refund of `from` refunds the one payment both now are (TXN-22).
  for (const { id } of await write.selectFrom('transaction').select('id').where('refund_of', '=', from.id).execute()) await write.update('transaction', id, { refund_of: into.id })
  // What `from` paid goes with the one payment both now are (CAT-24, CAT-26).
  await handedOn(write, from.id, into.id)
  await write.delete('transaction', from.id)
  // What the rule paired `into` on may no longer hold for the one payment (TXN-18).
  await reclassify(write, [into.id])
}

/**
 * TXN-8: a proposed Account's Transactions go into the Account its identifier is attached to, each matched as a Capture is
 * (TXN-10): the one Transaction with its reference takes its Captures, unless their Member edits disagree; with no match it
 * moves in; anything else moves in and waits in Review as a suspected duplicate (TXN-12). Items waiting about the proposed
 * Account then wait about the Account, for whoever reviews it.
 */
export async function attach(write: Writer<Tables>, from: string, target: Placed) {
  const moved: string[] = []
  for (const t of await write.selectFrom('transaction').select(['id', 'on_date', 'amount_minor', 'direction', 'reference', 'spender_id', 'notes', 'refund_of', 'payee_id', 'category_id', 'member_set']).where('account_id', '=', from).orderBy('id').execute()) {
    const { all, strong } = await candidates(write, target.id, { amountMinor: t.amount_minor, direction: t.direction, date: t.on_date, reference: t.reference }, moved)
    const only = strong.length === 1 ? strong[0]! : undefined
    if (only && !disagree(t, only)) {
      await absorb(write, t, only)
      continue
    }
    await write.update('transaction', t.id, { account_id: target.id })
    await respend(write, t.id, target)
    moved.push(t.id)
    const [first] = await capturesBehind(write, t.id)
    if (all.length > 0 && first) await raise(write, first, 'finance.duplicate', target)
    else await classify(write, t.id)
  }
  for (const waiting of await write.selectFrom('capture_account').select(['id', 'capture_id']).where('account_id', '=', from).execute()) {
    await write.update('capture_account', waiting.id, { account_id: target.id })
    for (const { id } of await write.selectFrom('review_item').select('id').where('capture_id', '=', waiting.capture_id).execute()) await write.update('review_item', id, { person_id: target.owner_id })
  }
}
