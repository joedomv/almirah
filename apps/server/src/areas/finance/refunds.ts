import type { Writer } from '../../core/visibility/visibility.ts'
import { repaid } from './bills.ts'
import { counterpartyOf } from './counterparty.ts'
import { shifted } from './parsers/alert.ts'
import type { Tables } from './schema/tables.ts'
import { transferOf } from './transfers.ts'

// Refunds (TXN-22).

/** How long after a purchase a credit from the same name is taken as its refund without asking. */
const REFUND_DAYS = 90

/**
 * The purchases a credit on an Account may refund: debits on the same Account, to the credit's Payee, on or before its
 * day, that are no Transfer (a Transfer is no purchase), newest first.
 */
export async function purchasesFor(write: Writer<Tables>, credit: { account_id: string; on_date: string; payee_id: string | null }) {
  if (!credit.payee_id) return []
  return write
    .selectFrom('transaction')
    .select(['id', 'on_date', 'amount_minor', 'currency', 'direction', 'description', 'account_id'])
    .where('account_id', '=', credit.account_id)
    .where('direction', '=', 'debit')
    .where('on_date', '<=', credit.on_date)
    .where('payee_id', '=', credit.payee_id)
    .where('id', 'not in', write.selectFrom('transfer').select('debit_id'))
    .orderBy('on_date', 'desc')
    .orderBy('id', 'desc')
    .execute()
}

/**
 * TXN-22: whether a credit refunds a purchase. It is a refund by itself only of the latest purchase from its Payee on its
 * Account, within 90 days, for no more than that purchase: `refund`. Any other credit from a Payee the Account has paid is
 * `review`, for the Member to say. `none` when it cannot be a refund, or a Member has said already (TXN-14).
 */
export async function refund(write: Writer<Tables>, transactionId: string): Promise<'refund' | 'review' | 'none'> {
  const credit = await write.selectFrom('transaction').select(['id', 'account_id', 'direction', 'amount_minor', 'on_date', 'payee_id', 'member_set', 'description']).where('id', '=', transactionId).executeTakeFirst()
  if (!credit || credit.direction !== 'credit' || JSON.parse(credit.member_set).includes('refund_of') || (await transferOf(write, credit.id))) return 'none'
  // TXN-34, TXN-35: a loan's interest collection is money paid in, never a refund of the charge it names; a reversed fee still is one (review finding 11).
  if (/\bINT\.? ?COLL\b/.test(counterpartyOf(credit.description) ?? '') && (await write.selectFrom('account').select('id').where('id', '=', credit.account_id).where('kind', 'in', ['loan', 'overdraft_loan']).executeTakeFirst())) return 'none'
  const [latest] = await purchasesFor(write, credit)
  if (!latest) return 'none'
  if (latest.on_date < shifted(credit.on_date, -REFUND_DAYS) || credit.amount_minor > latest.amount_minor) return 'review'
  await write.update('transaction', credit.id, { refund_of: latest.id })
  // A purchase refunded in full pays no Cycle any more (review finding 7).
  await repaid(write, [latest.id])
  return 'refund'
}

/** TXN-14, TXN-22: a Member says which purchase a credit refunds, or that it refunds none (null); no Capture changes it later. */
export async function refunds(write: Writer<Tables>, creditId: string, purchaseId: string | null) {
  const credit = await write.selectFrom('transaction').select(['member_set', 'refund_of']).where('id', '=', creditId).executeTakeFirstOrThrow()
  const set = new Set([...JSON.parse(credit.member_set), 'refund_of'])
  await write.update('transaction', creditId, { refund_of: purchaseId, member_set: JSON.stringify([...set]) })
  // What it refunds changed: the purchases it left and joined, and the credit itself, are matched again (review finding 7).
  await repaid(write, [creditId, ...[credit.refund_of, purchaseId].filter((id): id is string => id !== null)])
}
