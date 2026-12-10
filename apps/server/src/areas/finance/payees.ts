import { settled } from '../../core/core.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { APART } from './catalogue.ts'
import { carried, categorise, isOn, named, sideOf } from './categorising.ts'
import { categorised } from './merging.ts'
import { questioned } from './questions.ts'
import type { Tables } from './schema/tables.ts'
import { transferOf } from './transfers.ts'

// What Members do with Payees and Categories: correct a Transaction (TXN-14, CAT-9), rename and merge Payees (CAT-4).

/** A Member's say on a Transaction's Payee and Category. `always` makes the Category its Payee's rule (CAT-9). */
export interface CategoryEdit {
  payeeId?: string
  categoryId?: string | null
  always?: boolean
}

/** Why a Member's edit cannot be made, for a 400; undefined when it can. Only a Payee or Category the Member sees counts. */
export async function refusal(write: Writer<Tables>, transactionId: string, { payeeId, categoryId, always }: CategoryEdit) {
  if (typeof categoryId === 'string' && !(await write.selectFrom('category').select('id').where('id', '=', categoryId).executeTakeFirst())) return 'There is no Category with that id.'
  if (payeeId !== undefined) {
    const payee = await write.selectFrom('payee').select(['owner_id', 'private']).where('id', '=', payeeId).executeTakeFirst()
    if (!payee) return 'There is no Payee with that id.'
    const t = await write.selectFrom('transaction').select('account_id').where('id', '=', transactionId).executeTakeFirstOrThrow()
    if (!isOn(payee, await sideOf(write, t.account_id))) return APART
  }
  if (categoryId !== undefined && (await transferOf(write, transactionId))) return 'A Transfer has no Category.'
  if (always && typeof categoryId !== 'string') return 'Say which Category is always for this Payee, as categoryId.'
  return undefined
}

/**
 * After a Member set a Transaction's Payee or Category: with `always`, the Category becomes its Payee's rule and every
 * Transaction of that Payee the Member sees is categorised again, except those whose Category a Member set (CAT-9); a
 * Transaction of theirs elsewhere follows when the Categorise job runs as its Members. A suggestion waiting in Review for
 * this Transaction is answered (CAT-10).
 */
export async function corrected(write: Writer<Tables>, transactionId: string, always: boolean) {
  const t = await write.selectFrom('transaction').select(['payee_id', 'category_id']).where('id', '=', transactionId).executeTakeFirstOrThrow()
  if (always && t.payee_id) {
    await write.update('payee', t.payee_id, { category_id: t.category_id })
    for (const { id } of await write.selectFrom('transaction').select('id').where('payee_id', '=', t.payee_id).execute()) await categorise(write, id)
  } else await categorise(write, transactionId)
  const waiting = await write
    .selectFrom('review_item')
    .innerJoin('transaction_capture', 'transaction_capture.capture_id', 'review_item.capture_id')
    .select(['review_item.id', 'review_item.capture_id'])
    .where('transaction_capture.transaction_id', '=', transactionId)
    .where('review_item.kind', '=', 'finance.category')
    .execute()
  for (const item of waiting) await settled(write, item, 'merged')
  // CAT-13: a question their answer, or this edit, settled goes.
  await questioned(write)
}

/**
 * An Account changed Owner or Private: its Bills' Payees go to its side by name, first, so a Payee its Transactions leave
 * behind is never one a Bill still names (review finding 4); then its Transactions are named again there, and categorised
 * (CAT-1, TXN-14).
 */
export async function resided(write: Writer<Tables>, accountId: string) {
  const side = await sideOf(write, accountId)
  for (const bill of await write.selectFrom('bill').innerJoin('payee', 'payee.id', 'bill.payee_id').select(['bill.id', 'payee.name', 'payee.kind', 'payee.owner_id', 'payee.private']).where('bill.account_id', '=', accountId).execute()) {
    if (!isOn(bill, side)) await write.update('bill', bill.id, { payee_id: await carried(write, bill, side) })
  }
  for (const { id } of await write.selectFrom('transaction').select('id').where('account_id', '=', accountId).execute()) {
    await named(write, id)
    await categorised(write, id)
  }
  // CAT-13: their Payees are new ones, so what the Member is asked follows.
  await questioned(write)
}
