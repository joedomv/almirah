import type { Writer } from '../../core/visibility/visibility.ts'
import { counterpartyOf } from './counterparty.ts'
import { shifted } from './parsers/alert.ts'
import type { Tables } from './schema/tables.ts'
import { transferOf } from './transfers.ts'

// Refunds (TXN-22).

/** How long after a purchase a credit from the same name is taken as its refund without asking. */
const REFUND_DAYS = 90

/**
 * The purchases a credit on an Account may refund: debits on the same Account, to the same name as the alert wrote it, on
 * or before its day, that are no Transfer (a Transfer is no purchase), newest first.
 * shortcut: compares names in code over the Account's debits; #50 compares one Payee column in SQL instead.
 */
export async function purchasesFor(write: Writer<Tables>, credit: { account_id: string; on_date: string; description: string | null }) {
  const from = counterpartyOf(credit.description)
  if (!from) return []
  const debits = await write
    .selectFrom('transaction')
    .select(['id', 'on_date', 'amount_minor', 'currency', 'direction', 'description', 'account_id'])
    .where('account_id', '=', credit.account_id)
    .where('direction', '=', 'debit')
    .where('on_date', '<=', credit.on_date)
    .where('description', 'is not', null)
    .where('id', 'not in', write.selectFrom('transfer').select('debit_id'))
    .orderBy('on_date', 'desc')
    .orderBy('id', 'desc')
    .execute()
  return debits.filter((debit) => counterpartyOf(debit.description) === from)
}

/**
 * TXN-22: whether a credit refunds a purchase. It is a refund by itself only of the latest purchase from the same name on its
 * Account, within 90 days, for no more than that purchase: `refund`. Any other credit from a name the Account has paid is
 * `review`, for the Member to say. `none` when it cannot be a refund, or a Member has said already (TXN-14).
 */
export async function refund(write: Writer<Tables>, transactionId: string): Promise<'refund' | 'review' | 'none'> {
  const credit = await write.selectFrom('transaction').select(['id', 'account_id', 'direction', 'amount_minor', 'on_date', 'description', 'member_set']).where('id', '=', transactionId).executeTakeFirst()
  if (!credit || credit.direction !== 'credit' || JSON.parse(credit.member_set).includes('refund_of') || (await transferOf(write, credit.id))) return 'none'
  const [latest] = await purchasesFor(write, credit)
  if (!latest) return 'none'
  if (latest.on_date < shifted(credit.on_date, -REFUND_DAYS) || credit.amount_minor > latest.amount_minor) return 'review'
  await write.update('transaction', credit.id, { refund_of: latest.id })
  return 'refund'
}

/** TXN-14, TXN-22: a Member says which purchase a credit refunds, or that it refunds none (null); no Capture changes it later. */
export async function refunds(write: Writer<Tables>, creditId: string, purchaseId: string | null) {
  const credit = await write.selectFrom('transaction').select('member_set').where('id', '=', creditId).executeTakeFirstOrThrow()
  const set = new Set([...JSON.parse(credit.member_set), 'refund_of'])
  await write.update('transaction', creditId, { refund_of: purchaseId, member_set: JSON.stringify([...set]) })
}
