import { settled } from '../../core/core.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { APART } from './catalogue.ts'
import { carried, categorise, isOn, named, sideOf } from './categorising.ts'
import { categorised, memberSet } from './merging.ts'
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
 * TXN-14: a Member's Category on Transactions, marked as theirs. Never on a leg of a Transfer, whether this Member sees that
 * Transfer or not: there nothing is written and nothing is marked (CAT-6, review finding 2).
 */
export async function setByMember(write: Writer<Tables>, transactionIds: readonly string[], categoryId: string | null) {
  for (const id of transactionIds) {
    if ((await write.linked('transfer', ['debit_id', 'credit_id'], id)).length) continue
    const set = new Set([...(await memberSet(write, id)), 'category_id'])
    await write.update('transaction', id, { category_id: categoryId, category_suggested: 0, member_set: JSON.stringify([...set]) })
  }
}

/**
 * The Transactions a Payee's new rule is applied to at once (CAT-9): all of its own, but for a person, or a name that may be
 * one, not a payment of a Bill's Cycle, which keeps its Category, as the hourly catch-up leaves it (review finding 4). A
 * refund among them keeps taking its purchase's Category (TXN-22).
 */
const followingRule = (write: Writer<Tables>, payee: { id: string; kind: Tables['payee']['kind'] }) =>
  write
    .selectFrom('transaction')
    .select('id')
    .where('payee_id', '=', payee.id)
    .$if(payee.kind !== 'business', (query) => query.where('id', 'not in', write.selectFrom('cycle').select('transaction_id').where('transaction_id', 'is not', null)))

/**
 * After a Member set Transactions' Payee or Category: with `rule`, it becomes their Payee's rule, and the Payee's Transactions
 * the Member sees are categorised again, once, except those whose Category a Member set (CAT-9); a Transaction of theirs
 * elsewhere follows when the Categorise job runs as its Members. Suggestions waiting in Review for them are answered (CAT-10).
 */
export async function corrected(write: Writer<Tables>, transactionIds: readonly string[], rule?: string) {
  const [first] = transactionIds
  const payee = first
    ? await write.selectFrom('transaction').innerJoin('payee', 'payee.id', 'transaction.payee_id').select(['payee.id', 'payee.kind']).where('transaction.id', '=', first).executeTakeFirst()
    : undefined
  if (rule !== undefined && payee) {
    await write.update('payee', payee.id, { category_id: rule })
    for (const { id } of await followingRule(write, payee).execute()) await categorise(write, id)
  } else for (const id of transactionIds) await categorise(write, id)
  if (!transactionIds.length) return
  const waiting = await write
    .selectFrom('review_item')
    .innerJoin('transaction_capture', 'transaction_capture.capture_id', 'review_item.capture_id')
    .select(['review_item.id', 'review_item.capture_id'])
    .where('transaction_capture.transaction_id', 'in', transactionIds)
    .where('review_item.kind', '=', 'finance.category')
    .execute()
  for (const item of waiting) await settled(write, item, 'merged')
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
}
