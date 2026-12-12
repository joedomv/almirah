import { newId } from '../../core/db/id.ts'
import { Refused, type Viewer, type Writer } from '../../core/visibility/visibility.ts'
import { repaid } from './bills.ts'
import { counterpartyOf } from './counterparty.ts'
import { categorised } from './merging.ts'
import { shifted } from './parsers/alert.ts'
import { iciciCardPayment } from './parsers/icici-card-payment.ts'
import type { AccountKind, Tables } from './schema/tables.ts'

// Transfers between the Almirah's own Accounts (TXN-18 to TXN-21).
//
// Which Accounts may pair at all: two of one Person's, or any with one of the Almirah's. A Transfer across two Members'
// Accounts is never made, by the rule or by a Member, so a Member who speaks for one side's Owner can always see what that
// side is paired with (see `mayLink`).

/** A Transaction as pairing needs it, with its Account's Owner. */
export interface Side {
  id: string
  account_id: string
  owner_id: string | null
  amount_minor: number
  currency: string
  direction: 'debit' | 'credit'
  on_date: string
  description: string | null
  spender_id: string | null
  member_set: string
}

const opposite = { debit: 'credit', credit: 'debit' } as const

/** TXN-14: a Member linked, unlinked or ruled out this Transaction's Transfer, so the rule never pairs it again. */
const decided = (t: { member_set: string }) => JSON.parse(t.member_set).includes('transfer')

/** A Transaction on a confirmed Account, as the Viewer sees it: one on a proposed Account is paired once that is confirmed. */
export const sideOf = (write: Writer<Tables>, id: string): Promise<Side | undefined> =>
  write
    .selectFrom('transaction')
    .innerJoin('account', 'account.id', 'transaction.account_id')
    .select(['transaction.id', 'transaction.account_id', 'account.owner_id', 'transaction.amount_minor', 'transaction.currency', 'transaction.direction', 'transaction.on_date', 'transaction.description', 'transaction.spender_id', 'transaction.member_set'])
    .where('transaction.id', '=', id)
    .where('account.proposed_for', 'is', null)
    .executeTakeFirst()

/** The Transfer a Transaction is a side of, as the Viewer sees it. */
export const transferOf = (write: Writer<Tables>, transactionId: string) =>
  write
    .selectFrom('transfer')
    .select(['id', 'debit_id', 'credit_id', 'to_account_id', 'linked_by'])
    .where((eb) => eb.or([eb('debit_id', '=', transactionId), eb('credit_id', '=', transactionId)]))
    .executeTakeFirst()

/**
 * TXN-18: the Transactions the Viewer sees that may be the other side of `t`: on another confirmed Account that may pair
 * with its own, the opposite direction, the same amount and currency, within three days; and neither ruled out by a Member
 * nor in a Transfer a Member linked (TXN-14).
 */
export const otherSides = (write: Writer<Tables>, t: Side) =>
  write
    .selectFrom('transaction')
    .innerJoin('account', 'account.id', 'transaction.account_id')
    .select(['transaction.id', 'transaction.account_id', 'account.owner_id', 'account.name as account_name', 'transaction.amount_minor', 'transaction.currency', 'transaction.direction', 'transaction.on_date', 'transaction.description', 'transaction.spender_id', 'transaction.member_set'])
    .where('account.proposed_for', 'is', null)
    .where('transaction.account_id', '!=', t.account_id)
    .$if(t.owner_id !== null, (query) => query.where((eb) => eb.or([eb('account.owner_id', 'is', null), eb('account.owner_id', '=', t.owner_id)])))
    .where('transaction.direction', '=', opposite[t.direction])
    .where('transaction.amount_minor', '=', t.amount_minor)
    .where('transaction.currency', '=', t.currency)
    .where('transaction.on_date', '>=', shifted(t.on_date, -3))
    .where('transaction.on_date', '<=', shifted(t.on_date, 3))
    .where('transaction.member_set', 'not like', '%"transfer"%')
    .where('transaction.id', 'not in', write.selectFrom('transfer').select('debit_id').where('linked_by', '=', 'member'))
    .where('transaction.id', 'not in', write.selectFrom('transfer').select('credit_id').where('linked_by', '=', 'member').where('credit_id', 'is not', null))
    .orderBy('transaction.on_date')
    .orderBy('transaction.id')
    .execute()

/**
 * TXN-19: debits whose counterparty says where the money went, though no alert may ever come from there: to a clearing
 * corporation, into an investment Account (an SIP); an EMI, into a loan Account.
 */
const patterns: { counterparty: RegExp; kinds: readonly AccountKind[] }[] = [
  { counterparty: /\bclearing\b/i, kinds: ['investment'] },
  { counterparty: /\b(emi|loan)\b/i, kinds: ['loan', 'overdraft_loan'] },
]

/**
 * The Accounts a debit's counterparty says it went into (TXN-19): the Spender's own, confirmed, of the kind its pattern
 * names, among those the Viewer sees, when the debit's Account may pair with them. None for a debit no pattern recognises.
 */
export async function intoAccounts(write: Writer<Tables>, t: Side) {
  const pattern = t.direction === 'debit' && t.description ? patterns.find(({ counterparty }) => counterparty.test(t.description!)) : undefined
  if (!pattern || t.spender_id === null || (t.owner_id !== null && t.owner_id !== t.spender_id)) return []
  return write
    .selectFrom('account')
    .select(['id', 'name', 'owner_id'])
    .where('proposed_for', 'is', null)
    .where('owner_id', '=', t.spender_id)
    .where('kind', 'in', pattern.kinds)
    .where('id', '!=', t.account_id)
    .orderBy('name')
    .orderBy('id')
    .execute()
}

/** One-sided Transfers into `t`'s Account that `t`, a credit, may be the credit side of (TXN-19): the same amount, within three days. */
const waitingFor = (write: Writer<Tables>, t: Side) =>
  write
    .selectFrom('transfer')
    .innerJoin('transaction as debit', 'debit.id', 'transfer.debit_id')
    .select(['transfer.id', 'transfer.debit_id', 'transfer.linked_by', 'debit.on_date as debit_on'])
    .where('transfer.credit_id', 'is', null)
    .where('transfer.to_account_id', '=', t.account_id)
    .where('debit.amount_minor', '=', t.amount_minor)
    .where('debit.currency', '=', t.currency)
    .where('debit.on_date', '>=', shifted(t.on_date, -3))
    .where('debit.on_date', '<=', shifted(t.on_date, 3))
    .orderBy('transfer.id')
    .execute()

/** Other credits in `t`'s Account, in no Transfer, of its amount and within three days of the debit waiting for one. */
async function rivalCredits(write: Writer<Tables>, t: Side, debitOn: string) {
  const rivals = await write
    .selectFrom('transaction')
    .select('id')
    .where('account_id', '=', t.account_id)
    .where('id', '!=', t.id)
    .where('direction', '=', 'credit')
    .where('amount_minor', '=', t.amount_minor)
    .where('currency', '=', t.currency)
    .where('on_date', '>=', shifted(debitOn, -3))
    .where('on_date', '<=', shifted(debitOn, 3))
    .where('member_set', 'not like', '%"transfer"%')
    .where('id', 'not in', write.selectFrom('transfer').select('credit_id').where('credit_id', 'is not', null))
    .execute()
  return rivals.length
}

/** Links a debit and its credit, or for a one-sided Transfer the Account it went into, as a Transfer. */
async function linked(write: Writer<Tables>, debit: Side, credit: Side | null, toAccountId: string, linkedBy: 'rule' | 'member') {
  const id = newId()
  await write.insert('transfer', { id, debit_id: debit.id, credit_id: credit?.id ?? null, to_account_id: toAccountId, linked_by: linkedBy })
  return id
}

/** The two sides of a pair, the debit first. */
const ordered = (one: Side, other: Side): [Side, Side] => (one.direction === 'debit' ? [one, other] : [other, one])

/** What tells a matching amount and date apart from chance (TXN-19): a pattern, or one side's alert naming the other Account. */
async function corroborated(write: Writer<Tables>, debit: Side, credit: Side) {
  // A card bill payment: the card's own alert says a payment was received.
  const kinds = await write
    .selectFrom('transaction_capture')
    .innerJoin('capture', 'capture.id', 'transaction_capture.capture_id')
    .select('capture.kind')
    .where('transaction_capture.transaction_id', '=', credit.id)
    .execute()
  if (kinds.some(({ kind }) => kind === iciciCardPayment.kind)) return true
  return (await names(write, debit.description, credit.account_id)) || (await names(write, credit.description, debit.account_id))
}

/**
 * TXN-34: ICICI's interest collection for a loan, as a statement keeps it (the loan's account number masked to its last
 * four, TXN-25): `XXXXXXXX1234:Int.Coll:<period>` on the paying side, `…:Transfer Int.Coll:…` on the loan. It names the
 * Account only when that Account is a loan or an Overdraft loan whose own identifier is those four digits.
 */
async function collects(write: Writer<Tables>, said: string, accountId: string) {
  const digits = /^X{5,}(\d{4}):(?:TRANSFER )?INT\.COLL:/.exec(said)?.[1]
  if (!digits) return false
  const own = await write.selectFrom('account').innerJoin('account_identifier', 'account_identifier.account_id', 'account.id').select('account.id').where('account.id', '=', accountId).where('account.kind', 'in', ['loan', 'overdraft_loan']).where('account_identifier.value', '=', digits).executeTakeFirst()
  return own !== undefined
}

/** An alert's other side names an Account: one of its identifiers, or its Owner's own name. */
async function names(write: Writer<Tables>, description: string | null, accountId: string) {
  const said = counterpartyOf(description)
  if (!said) return false
  const identifiers = await write.selectFrom('account_identifier').select('value').where('account_id', '=', accountId).execute()
  const named = (value: string) => new RegExp(`(^|[^0-9A-Z])${value.toUpperCase().replace(/[^0-9A-Z]/g, '')}($|[^0-9A-Z])`).test(said)
  if (identifiers.some(({ value }) => named(value))) return true
  if (await collects(write, said, accountId)) return true
  const owner = await write.selectFrom('account').innerJoin('person', 'person.id', 'account.owner_id').select('person.name').where('account.id', '=', accountId).executeTakeFirst()
  return owner !== undefined && counterpartyOf(owner.name) === said
}

export type Paired = 'paired' | 'none' | 'ambiguous'

/** A debit out of a loan or an Overdraft loan that is not an interest charge (TXN-34, TXN-35). */
async function drawnOut(write: Writer<Tables>, t: Side) {
  if (t.direction !== 'debit' || /\bINT\.? ?COLL\b|\bINTEREST\b/.test(counterpartyOf(t.description) ?? '')) return false
  return (await write.selectFrom('account').select('id').where('id', '=', t.account_id).where('kind', 'in', ['loan', 'overdraft_loan']).executeTakeFirst()) !== undefined
}

/**
 * TXN-18, TXN-19: pairs a Transaction in no Transfer, when the evidence settles it:
 * - a credit takes the one one-sided Transfer waiting in its Account for it;
 * - one Transaction could be its other side, nothing else could be that one's, and a pattern or an alert corroborates it;
 * - with no other side, a debit's counterparty names the one Account it went into.
 * Anything else that matches is `ambiguous`, for Review ("Is this a Transfer?"), and nothing is guessed. A pair the rule made
 * that this Transaction now contests is reopened: it goes, and this one's Review item decides.
 */
export async function pair(write: Writer<Tables>, transactionId: string): Promise<Paired> {
  const t = await sideOf(write, transactionId)
  if (!t || decided(t) || (await transferOf(write, t.id))) return 'none'
  if (t.direction === 'credit') {
    const waiting = await waitingFor(write, t)
    // Another credit that could fill the same one-sided Transfer: nothing is guessed (review finding 6).
    if (waiting.length === 1 && (await rivalCredits(write, t, waiting[0]!.debit_on)) > 0) return 'ambiguous'
    if (waiting.length === 1) {
      await write.update('transfer', waiting[0]!.id, { credit_id: t.id })
      return 'paired'
    }
    if (waiting.length > 1) return 'ambiguous'
  }
  const candidates = await otherSides(write, t)
  if (candidates.length === 0) {
    const [into, ...others] = await intoAccounts(write, t)
    // TXN-34: money drawn out of a loan is a Transfer, never spending; with no other side seen yet, the Member is asked.
    if (!into) return (await drawnOut(write, t)) ? 'ambiguous' : 'none'
    if (others.length > 0) return 'ambiguous'
    await linked(write, t, null, into.id, 'rule')
    return 'paired'
  }
  if (candidates.length > 1) return 'ambiguous'
  const other = candidates[0]!
  const rivals = (await otherSides(write, other)).filter((rival) => rival.id !== t.id)
  const taken = await transferOf(write, other.id)
  if (taken || rivals.length > 0) {
    // A pair the rule made with one of the rivals is contested now: it is reopened, for the Member to decide.
    if (taken?.linked_by === 'rule' && rivals.some((rival) => rival.id === taken.debit_id || rival.id === taken.credit_id)) await write.delete('transfer', taken.id)
    return taken?.linked_by === 'member' ? 'none' : 'ambiguous'
  }
  const [debit, credit] = ordered(t, other)
  if (!(await corroborated(write, debit, credit))) return 'ambiguous'
  try {
    await linked(write, debit, credit, credit.account_id, 'rule')
  } catch (e) {
    // The other side is already paired with one this Viewer cannot see: to them it stays as it was, and nothing is said.
    if (e instanceof Refused) return 'none'
    throw e
  }
  return 'paired'
}

/**
 * Final review, privacy 6: whether everyone who sees `t` sees everything that may be its other side (the Transactions and
 * one-sided Transfers it may pair with, theirs in turn, and the Accounts its words may name). Only then may its waiting on
 * "Is this a Transfer?" show to them all: otherwise it would tell them something Private is there.
 */
export async function seenAlike(write: Writer<Tables>, transactionId: string) {
  const t = await sideOf(write, transactionId)
  if (!t) return false
  const sides = await otherSides(write, t)
  const further = []
  for (const side of sides) further.push(...(await otherSides(write, side)))
  const others = [
    ...[...sides, ...further].filter((side) => side.id !== t.id).map((side) => ({ table: 'transaction' as const, id: side.id })),
    ...(t.direction === 'credit' ? (await waitingFor(write, t)).map((transfer) => ({ table: 'transfer' as const, id: transfer.id })) : []),
    ...(await intoAccounts(write, t)).map((account) => ({ table: 'account' as const, id: account.id })),
  ]
  return write.alsoSeen('transaction', t.id, others)
}

/** Who is linking, as `mayLink` needs it: the Viewer, and whether they see every Account (`hidesAny` is false). */
export interface Linker {
  viewer: Viewer
  seesAll: boolean
}

/**
 * Whether a Member may link a Transaction on an Account of this Owner (TXN-20), decided before anything is said about the
 * Transaction's own Transfer, so an answer never tells of a Transfer they cannot see. They may when they would see whatever
 * it could be paired with: a Full Member who speaks for its Owner (that Person or their Guardian) sees all of that Person's
 * Accounts and the Almirah's; one of the Almirah's may pair with anyone's, so only a Member who sees every Account may.
 */
const mayLink = ({ viewer, seesAll }: Linker, ownerId: string | null) =>
  viewer.role === 'full' && (ownerId === null ? seesAll : ownerId === viewer.personId || viewer.guardianOf.includes(ownerId))

const NOT_YOURS = 'You can link a Transfer only between Accounts whose every possible other side you can see: ask a Member who sees them all.'

/** TXN-14: a Member's say on these Transactions' Transfers is theirs: the rule never pairs them again. */
async function decidedBy(write: Writer<Tables>, sides: readonly { id: string }[]) {
  for (const { id } of sides) {
    const t = await write.selectFrom('transaction').select('member_set').where('id', '=', id).executeTakeFirst()
    if (t && !decided(t)) await write.update('transaction', id, { member_set: JSON.stringify([...JSON.parse(t.member_set), 'transfer']) })
  }
}

type Refusal = { refused: 400 | 403 | 404 | 409; error: string }

/**
 * TXN-20: a Member's Transfer: a debit and a credit, or a debit and the Account it went into (TXN-19). Both Accounts must be
 * ones that may pair, and the Member must pass `mayLink` for both. A pair the rule made with either side gives way, and
 * what it leaves is returned for the caller to classify again; one a Member made is answered as taken.
 */
export async function linkByMember(write: Writer<Tables>, linker: Linker, debitId: string, other: { creditId: string } | { accountId: string }): Promise<{ id: string; freed: string[] } | Refusal> {
  const debit = await sideOf(write, debitId)
  const credit = 'creditId' in other ? await sideOf(write, other.creditId) : undefined
  const into =
    'accountId' in other
      ? await write.selectFrom('account').select(['id', 'owner_id']).where('id', '=', other.accountId).where('proposed_for', 'is', null).executeTakeFirst()
      : credit && { id: credit.account_id, owner_id: credit.owner_id }
  if (!debit || !into) return { refused: 404, error: 'There is no Transaction or Account with that id.' }
  if (debit.direction !== 'debit' || (credit && credit.direction !== 'credit')) return { refused: 400, error: 'Give a debit as debitId and a credit as creditId.' }
  if (debit.account_id === into.id) return { refused: 400, error: 'A Transfer moves money between two Accounts.' }
  if (debit.owner_id !== null && into.owner_id !== null && debit.owner_id !== into.owner_id) return { refused: 400, error: "A Transfer is between one Person's Accounts, or with one of the Almirah's." }
  if (!mayLink(linker, debit.owner_id) || !mayLink(linker, into.owner_id)) return { refused: 403, error: NOT_YOURS }
  const sides = [debit, ...(credit ? [credit] : [])]
  const freed: string[] = []
  for (const side of sides) {
    const was = await transferOf(write, side.id)
    if (!was) continue
    if (was.linked_by === 'member') return { refused: 409, error: 'One of them is part of a Transfer already: unlink that first.' }
    await write.delete('transfer', was.id)
    freed.push(...[was.debit_id, was.credit_id].filter((id): id is string => id !== null && !sides.some((s) => s.id === id)))
  }
  const id = await linked(write, debit, credit ?? null, into.id, 'member')
  await decidedBy(write, sides)
  // CAT-24: the payment it now is may pay a Cycle, or stop paying one.
  await repaid(write, [debit.id])
  return { id, freed }
}

/** TXN-18: a Member says this Transaction is no Transfer, with any candidate. Returns the candidates, for the caller to classify again. */
export async function ruledOut(write: Writer<Tables>, transactionId: string) {
  const t = await sideOf(write, transactionId)
  if (!t) return []
  const candidates = await otherSides(write, t)
  await decidedBy(write, [t])
  return candidates.map(({ id }) => id)
}

/** TXN-20: a Member unlinks a Transfer; neither side is paired by the rule again (TXN-14), and no Transaction is deleted. False when the Viewer sees no such Transfer. */
export async function unlink(write: Writer<Tables>, id: string) {
  const transfer = await write.selectFrom('transfer').select(['debit_id', 'credit_id']).where('id', '=', id).executeTakeFirst()
  if (!transfer) return false
  await write.delete('transfer', id)
  const legs = [transfer.debit_id, ...(transfer.credit_id ? [transfer.credit_id] : [])]
  await decidedBy(write, legs.map((leg) => ({ id: leg })))
  // Two payments now, each with its Category again (CAT-6, review finding 7), and each matched again (CAT-24).
  for (const leg of legs) await categorised(write, leg)
  await repaid(write, legs)
  return true
}

/**
 * TXN-18: after a split or a merge changed a Transaction's amount, date or Captures, a pair the rule made on it no longer
 * has the evidence it was made on: it goes. Returns its sides, for the caller to classify again.
 */
export async function reopened(write: Writer<Tables>, transactionId: string) {
  const was = await transferOf(write, transactionId)
  if (!was || was.linked_by !== 'rule') return []
  await write.delete('transfer', was.id)
  return [was.debit_id, was.credit_id].filter((id): id is string => id !== null)
}
