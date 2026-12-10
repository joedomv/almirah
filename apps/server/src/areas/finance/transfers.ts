import { newId } from '../../core/db/id.ts'
import { Refused, type Writer } from '../../core/visibility/visibility.ts'
import { shifted } from './parsers/alert.ts'
import type { Tables } from './schema/tables.ts'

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

export const sideOf = (write: Writer<Tables>, id: string) =>
  write.selectFrom('transaction').select(['id', 'account_id', 'amount_minor', 'currency', 'direction', 'on_date']).where('id', '=', id).executeTakeFirst()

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
  if (!t || (await transferOf(write, t.id))) return 'none'
  const [other, ...more] = await otherSides(write, t)
  if (!other) return 'none'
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
