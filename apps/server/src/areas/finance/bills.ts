import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { shifted } from './parsers/alert.ts'
import type { Every, Tables } from './schema/tables.ts'

// Bills and their Cycles (CAT-16 to CAT-29): schedules, what a Cycle's status is today, and starting a Bill's Cycles.

/** CAT-25: a Cycle becomes due this many days before its due date. */
export const DUE_BEFORE_DAYS = 3

/** What a Member sees of a Cycle's state (CAT-22). */
export type CycleStatus = 'upcoming' | 'due' | 'paid' | 'overdue' | 'skipped'

/** CAT-25: paid and skipped are kept; otherwise due three days before its due date and overdue the day after, in the Almirah's time zone. */
export function statusOf(cycle: { due_on: string; status: 'open' | 'paid' | 'skipped' }, today: string): CycleStatus {
  if (cycle.status !== 'open') return cycle.status
  if (today > cycle.due_on) return 'overdue'
  return today >= shifted(cycle.due_on, -DUE_BEFORE_DAYS) ? 'due' : 'upcoming'
}

/** A schedule (CAT-16). */
export interface Schedule {
  every: Every
  every_days: number | null
}

const MONTHS: Record<Exclude<Every, 'days'>, number> = { month: 1, quarter: 3, year: 12 }

/** The due date after `date` on a schedule. Months keep the day, or the month's last day when it has fewer (31 January, then 28 February). */
export function nextDue(date: string, { every, every_days }: Schedule): string {
  if (every === 'days') return shifted(date, every_days ?? 1)
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const months = m - 1 + MONTHS[every]
  const last = new Date(Date.UTC(y, months + 1, 0)).getUTCDate()
  return new Date(Date.UTC(y, months, Math.min(d, last))).toISOString().slice(0, 10)
}

/** A Bill's first Cycle, due on `dueOn`, expecting its amount. */
export async function firstCycle(write: Writer<Tables>, bill: { id: string; expected_minor: number }, dueOn: string) {
  await write.insert('cycle', { id: newId(), bill_id: bill.id, due_on: dueOn, expected_minor: bill.expected_minor, status: 'open', transaction_id: null })
}

/** CAT-24: a payment counts for a Cycle within five days of its due date. */
export const MATCH_DAYS = 5

/** CAT-24: within 20% of the expected amount; exactly it for a fixed Bill. */
const amountFits = (amountMinor: number, cycle: { expected_minor: number; fixed: number }) =>
  cycle.fixed === 1 ? amountMinor === cycle.expected_minor : 5 * Math.abs(amountMinor - cycle.expected_minor) <= cycle.expected_minor

/**
 * CAT-24: the open Cycles of the confirmed Bills a Transaction may pay: on its Account, to its Payee, within five days of
 * the due date and near the expected amount. A Cycle a Member settled, or one already paid, is never a candidate (CAT-26).
 */
async function payable(write: Writer<Tables>, t: Pick<Tables['transaction'], 'account_id' | 'on_date' | 'amount_minor' | 'direction' | 'payee_id'>) {
  if (t.direction !== 'debit') return []
  const open = await write
    .selectFrom('cycle')
    .innerJoin('bill', 'bill.id', 'cycle.bill_id')
    .select(['cycle.id', 'cycle.expected_minor', 'bill.fixed', 'bill.payee_id'])
    .where('bill.status', '=', 'confirmed')
    .where('bill.account_id', '=', t.account_id)
    .where('cycle.status', '=', 'open')
    .where('cycle.set_by', '=', 'code')
    .where('cycle.due_on', '>=', shifted(t.on_date, -MATCH_DAYS))
    .where('cycle.due_on', '<=', shifted(t.on_date, MATCH_DAYS))
    .orderBy('cycle.due_on')
    .execute()
  return open.filter((cycle) => cycle.payee_id !== null && cycle.payee_id === t.payee_id && amountFits(t.amount_minor, cycle))
}

/**
 * CAT-24: marks the one Cycle a Transaction pays as paid by it. What code had marked paid by it before is opened again
 * first, so a Transaction that changed (merged, paired as a Transfer) is matched afresh; a Member's choice stays (CAT-26).
 * Returns `ambiguous` when more than one Cycle fits, for the caller to ask a Member.
 */
export async function paying(write: Writer<Tables>, transactionId: string): Promise<'paid' | 'none' | 'ambiguous'> {
  const t = await write.selectFrom('transaction').select(['id', 'account_id', 'on_date', 'amount_minor', 'direction', 'payee_id']).where('id', '=', transactionId).executeTakeFirst()
  if (!t) return 'none'
  const marked = await write.selectFrom('cycle').select(['id', 'set_by']).where('transaction_id', '=', t.id).execute()
  if (marked.some((cycle) => cycle.set_by === 'member')) return 'paid'
  for (const cycle of marked) await write.update('cycle', cycle.id, { status: 'open', transaction_id: null })
  const fits = await payable(write, t)
  if (fits.length > 1) return 'ambiguous'
  if (!fits[0]) return 'none'
  await write.update('cycle', fits[0].id, { status: 'paid', transaction_id: t.id })
  return 'paid'
}

/** An Account's Owner and Private, as seeing it needs. */
type Seen = { owner_id: string | null; private: number }

/**
 * Whether everyone who sees a Bill's Account sees the Account a payment came from, so marking a Cycle paid tells nobody of a
 * payment they cannot see (ADR 0003): a shared Account, or the Bill's own Owner's Private one when the Bill is Private too.
 */
export const covers = (paidFrom: Seen, billAccount: Seen) => paidFrom.private === 0 || (billAccount.private === 1 && billAccount.owner_id === paidFrom.owner_id)

/**
 * CAT-26: a Member marks a Cycle paid, by a Transaction or by none, skips it, or opens it again. Code never changes it after.
 * Undefined when the Viewer sees no such Cycle; a string says why not.
 */
export async function settleCycle(write: Writer<Tables>, cycleId: string, status: 'paid' | 'skipped' | 'open', transactionId: string | null): Promise<string | undefined | true> {
  const cycle = await write
    .selectFrom('cycle')
    .innerJoin('bill', 'bill.id', 'cycle.bill_id')
    .innerJoin('account', 'account.id', 'bill.account_id')
    .select(['cycle.id', 'account.owner_id', 'account.private'])
    .where('cycle.id', '=', cycleId)
    .executeTakeFirst()
  if (!cycle) return undefined
  if (transactionId !== null) {
    const paidFrom = await write.selectFrom('transaction').innerJoin('account', 'account.id', 'transaction.account_id').select(['account.owner_id', 'account.private']).where('transaction.id', '=', transactionId).executeTakeFirst()
    if (!paidFrom) return 'There is no Transaction with that id.'
    if (!covers(paidFrom, cycle)) return 'A payment from a Private Account can only pay a Bill of that Account\'s Owner that is Private too.'
    // What code had marked paid by it is not, now that a Member says which Cycle it paid.
    for (const other of await write.selectFrom('cycle').select('id').where('transaction_id', '=', transactionId).where('set_by', '=', 'code').execute()) {
      await write.update('cycle', other.id, { status: 'open', transaction_id: null })
    }
  }
  await write.update('cycle', cycle.id, { status, transaction_id: status === 'paid' ? transactionId : null, set_by: 'member' })
  return true
}
