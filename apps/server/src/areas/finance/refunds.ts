import type { Writer } from '../../core/visibility/visibility.ts'
import type { Tables } from './schema/tables.ts'
import { transferOf } from './transfers.ts'

// Refunds (TXN-22).

/**
 * Who a Transaction's money went to or came from, as refunds compare it: the other side's name as the alert wrote it,
 * without case or extra spaces.
 * shortcut: Payees arrive with #50; then this becomes the Transaction's Payee, and `refund` compares `payee_id` instead.
 */
export const counterparty = (description: string | null) => description?.replace(/\s+/g, ' ').trim().toUpperCase() || null

/**
 * TXN-22: a credit from someone the Account has paid before is a refund of the latest such payment on or before its day,
 * unless a Member set what it refunds (TXN-14). It then reduces spending.
 */
export async function refund(write: Writer<Tables>, transactionId: string) {
  const credit = await write.selectFrom('transaction').select(['id', 'account_id', 'direction', 'on_date', 'description', 'member_set']).where('id', '=', transactionId).executeTakeFirst()
  const from = counterparty(credit?.description ?? null)
  if (!credit || credit.direction !== 'credit' || !from || JSON.parse(credit.member_set).includes('refund_of') || (await transferOf(write, credit.id))) return
  // shortcut: compares in code every earlier debit on the Account that names someone; #50 compares one Payee column in SQL.
  const debits = await write
    .selectFrom('transaction')
    .select(['id', 'description'])
    .where('account_id', '=', credit.account_id)
    .where('direction', '=', 'debit')
    .where('on_date', '<=', credit.on_date)
    .where('description', 'is not', null)
    .orderBy('on_date', 'desc')
    .orderBy('id', 'desc')
    .execute()
  const purchase = debits.find((debit) => counterparty(debit.description) === from)
  if (purchase) await write.update('transaction', credit.id, { refund_of: purchase.id })
}
