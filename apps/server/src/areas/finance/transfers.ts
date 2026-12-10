import { newId } from '../../core/db/id.ts'
import { Refused, type Writer } from '../../core/visibility/visibility.ts'
import { shifted } from './parsers/alert.ts'
import type { AccountKind, Tables } from './schema/tables.ts'

// Transfers between the Almirah's own Accounts (TXN-18 to TXN-21).

/** A Transaction as pairing needs it. */
interface Side {
  id: string
  account_id: string
  amount_minor: number
  currency: string
  direction: 'debit' | 'credit'
  on_date: string
}

/** A Transaction as a counterparty pattern needs it: who spent it, and to whom (TXN-19). */
interface Paid extends Side {
  description: string | null
  spender_id: string | null
}

const opposite = { debit: 'credit', credit: 'debit' } as const

/**
 * TXN-18: the Transactions the Viewer sees that may be the other side of `t`: on another confirmed Account, the opposite
 * direction, the same amount and currency, within three days, and in no Transfer a Member linked (TXN-14).
 */
export const otherSides = (write: Writer<Tables>, t: Side) =>
  write
    .selectFrom('transaction')
    .innerJoin('account', 'account.id', 'transaction.account_id')
    .select(['transaction.id', 'transaction.account_id', 'account.name as account_name', 'transaction.amount_minor', 'transaction.currency', 'transaction.direction', 'transaction.on_date', 'transaction.description'])
    .where('account.proposed_for', 'is', null)
    .where('transaction.account_id', '!=', t.account_id)
    .where('transaction.direction', '=', opposite[t.direction])
    .where('transaction.amount_minor', '=', t.amount_minor)
    .where('transaction.currency', '=', t.currency)
    .where('transaction.on_date', '>=', shifted(t.on_date, -3))
    .where('transaction.on_date', '<=', shifted(t.on_date, 3))
    .where('transaction.id', 'not in', write.selectFrom('transfer').select('debit_id').where('linked_by', '=', 'member'))
    .where('transaction.id', 'not in', write.selectFrom('transfer').select('credit_id').where('linked_by', '=', 'member'))
    .orderBy('transaction.on_date')
    .orderBy('transaction.id')
    .execute()

/** A Transaction on a confirmed Account, as the Viewer sees it: one on a proposed Account is paired once that is confirmed. */
export const sideOf = (write: Writer<Tables>, id: string) =>
  write
    .selectFrom('transaction')
    .innerJoin('account', 'account.id', 'transaction.account_id')
    .select(['transaction.id', 'transaction.account_id', 'transaction.amount_minor', 'transaction.currency', 'transaction.direction', 'transaction.on_date', 'transaction.description', 'transaction.spender_id', 'transaction.member_set'])
    .where('transaction.id', '=', id)
    .where('account.proposed_for', 'is', null)
    .executeTakeFirst()

/** TXN-14: a Member linked or unlinked this Transaction's Transfer, so the rule never pairs it again. */
const memberLinked = (t: { member_set: string }) => JSON.parse(t.member_set).includes('transfer')

export async function setByMember(write: Writer<Tables>, t: { id: string; member_set: string }) {
  if (!memberLinked(t)) await write.update('transaction', t.id, { member_set: JSON.stringify([...JSON.parse(t.member_set), 'transfer']) })
}

/**
 * TXN-19: debits whose counterparty says where the money went, though no alert comes from there: to a clearing corporation,
 * into an investment Account (an SIP); an EMI, into a loan Account. A Transfer's other side is made there.
 */
const patterns: { counterparty: RegExp; kinds: readonly AccountKind[] }[] = [
  { counterparty: /\bclearing\b/i, kinds: ['investment'] },
  { counterparty: /\b(emi|loan)\b/i, kinds: ['loan', 'overdraft_loan'] },
]

/**
 * The Accounts a debit's counterparty says it went into (TXN-19): the Spender's own, confirmed, of the kind its pattern
 * names, among those the Viewer sees. None for a debit no pattern recognises, or with no Spender.
 */
export async function intoAccounts(write: Writer<Tables>, t: Paid) {
  const pattern = t.direction === 'debit' && t.description ? patterns.find(({ counterparty }) => counterparty.test(t.description!)) : undefined
  if (!pattern || t.spender_id === null) return []
  return write
    .selectFrom('account')
    .select(['id', 'name'])
    .where('proposed_for', 'is', null)
    .where('owner_id', '=', t.spender_id)
    .where('kind', 'in', pattern.kinds)
    .where('id', '!=', t.account_id)
    .orderBy('name')
    .orderBy('id')
    .execute()
}

/** TXN-19: the other side of a recognised debit, made in the Account it went into, and the two linked as a Transfer. */
export async function intoAccount(write: Writer<Tables>, t: Paid, accountId: string, linkedBy: 'rule' | 'member') {
  const credit = { ...t, id: newId(), account_id: accountId, direction: 'credit' as const }
  await write.insert('transaction', {
    id: credit.id,
    account_id: accountId,
    on_date: t.on_date,
    amount_minor: t.amount_minor,
    currency: t.currency,
    direction: 'credit',
    description: t.description,
    spender_id: t.spender_id,
    status: 'provisional',
  })
  await linkTransfer(write, t, credit, linkedBy)
}

/** The Transfer a Transaction is a side of, as the Viewer sees it. */
export const transferOf = (write: Writer<Tables>, transactionId: string) =>
  write
    .selectFrom('transfer')
    .select(['id', 'debit_id', 'credit_id', 'linked_by'])
    .where((eb) => eb.or([eb('debit_id', '=', transactionId), eb('credit_id', '=', transactionId)]))
    .executeTakeFirst()

/** Links two Transactions as a Transfer, the debit first. */
export async function linkTransfer(write: Writer<Tables>, one: Side, other: Side, linkedBy: 'rule' | 'member') {
  const [debit, credit] = one.direction === 'debit' ? [one, other] : [other, one]
  const id = newId()
  await write.insert('transfer', { id, debit_id: debit.id, credit_id: credit.id, linked_by: linkedBy })
  return id
}

/**
 * TXN-18: a Transaction in no Transfer is paired with the other side the Viewer can see, when nothing else could be either
 * side: one Transaction could be its other side, and nothing but it could be that one's. When the evidence cannot tell one
 * pair from another (two debits and one credit of the same amount), it is `ambiguous`, for Review, and nothing is guessed:
 * a pair the rule made earlier stays until the Member decides.
 */
export async function pair(write: Writer<Tables>, transactionId: string): Promise<'paired' | 'none' | 'ambiguous'> {
  const t = await sideOf(write, transactionId)
  if (!t || memberLinked(t) || (await transferOf(write, t.id))) return 'none'
  const [other, ...more] = await otherSides(write, t)
  if (!other) {
    // No alert shows the other side: the counterparty may say which Account it is in. Where there is none, it is spending (TXN-21).
    const [into, ...others] = await intoAccounts(write, t)
    if (!into) return 'none'
    if (others.length > 0) return 'ambiguous'
    await intoAccount(write, t, into.id, 'rule')
    return 'paired'
  }
  if (more.length > 0 || (await otherSides(write, other)).some((rival) => rival.id !== t.id)) return 'ambiguous'
  try {
    await linkTransfer(write, t, other, 'rule')
  } catch (e) {
    // The other side is already paired with one this Viewer cannot see: to them it stays as it was, and nothing is said.
    if (e instanceof Refused) return 'none'
    throw e
  }
  return 'paired'
}

/**
 * TXN-20: a Member links a debit and a credit on two Accounts as a Transfer, whatever their amounts. Neither may be in a
 * Transfer already, seen or not: both are answered alike, so a hidden one is never told apart.
 */
export async function linkByMember(write: Writer<Tables>, debitId: string, creditId: string): Promise<{ id: string } | { refused: 400 | 404 | 409; error: string }> {
  const [debit, credit] = [await sideOf(write, debitId), await sideOf(write, creditId)]
  if (!debit || !credit) return { refused: 404, error: 'There is no Transaction with that id.' }
  if (debit.direction !== 'debit' || credit.direction !== 'credit') return { refused: 400, error: 'Give a debit as debitId and a credit as creditId.' }
  if (debit.account_id === credit.account_id) return { refused: 400, error: 'A Transfer moves money between two Accounts.' }
  const taken = { refused: 409 as const, error: 'One of them is part of a Transfer already: unlink that first.' }
  if ((await transferOf(write, debit.id)) || (await transferOf(write, credit.id))) return taken
  try {
    const id = await linkTransfer(write, debit, credit, 'member')
    for (const side of [debit, credit]) await setByMember(write, side)
    return { id }
  } catch (e) {
    if (e instanceof Refused) return taken
    throw e
  }
}

/**
 * TXN-20: a Member unlinks a Transfer; neither side is paired by the rule again (TXN-14). A side made for the Transfer from
 * no alert (TXN-19) goes with it. False when the Viewer sees no such Transfer.
 */
export async function unlink(write: Writer<Tables>, id: string) {
  const transfer = await write.selectFrom('transfer').select(['debit_id', 'credit_id']).where('id', '=', id).executeTakeFirst()
  if (!transfer) return false
  await write.delete('transfer', id)
  for (const sideId of [transfer.debit_id, transfer.credit_id]) {
    const fromAlert = await write.selectFrom('transaction_capture').select('id').where('transaction_id', '=', sideId).executeTakeFirst()
    const side = await write.selectFrom('transaction').select(['id', 'member_set']).where('id', '=', sideId).executeTakeFirstOrThrow()
    if (fromAlert) await setByMember(write, side)
    else await write.delete('transaction', sideId)
  }
  return true
}
