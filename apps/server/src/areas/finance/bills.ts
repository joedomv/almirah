import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { payeeFor, sideOf } from './categorising.ts'
import { shifted, type AlertFields } from './parsers/alert.ts'
import { owedOn } from './overdraft.ts'
import { waitingOnTransfer } from './spending.ts'
import { transferOf } from './transfers.ts'
import type { AccountKind, BillKind, Every, Tables } from './schema/tables.ts'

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

/**
 * The `k`-th date of a schedule from its anchor, the Bill's first due date (k = 0 is the anchor). Months keep the anchor's
 * day, or the month's last day when it has fewer, each time from the anchor: 31 January, 28 February, 31 March.
 */
function occurrence(anchor: string, { every, every_days }: Schedule, k: number): string {
  if (every === 'days') return shifted(anchor, k * (every_days ?? 1))
  const [y = 0, m = 1, d = 1] = anchor.split('-').map(Number)
  const months = m - 1 + k * MONTHS[every]
  const last = new Date(Date.UTC(y, months + 1, 0)).getUTCDate()
  return new Date(Date.UTC(y, months, Math.min(d, last))).toISOString().slice(0, 10)
}

/** CAT-22: the first date of a schedule anchored on `anchor` that falls after `after` (review finding 9). */
export function nextScheduled(anchor: string, schedule: Schedule, after: string): string {
  const step = schedule.every === 'days' ? (schedule.every_days ?? 1) : MONTHS[schedule.every] * 28
  // Start a little before `after`, counted in the shortest steps the schedule can take, then walk forward.
  let k = Math.max(0, Math.floor((Date.parse(after) - Date.parse(anchor)) / (step * 24 * 60 * 60_000)) - 2)
  while (occurrence(anchor, schedule, k) <= after) k++
  return occurrence(anchor, schedule, k)
}

/** The due date a schedule gives after `date`, counted from `date` itself: for a suggestion's next due date. */
export const nextDue = (date: string, schedule: Schedule) => nextScheduled(date, schedule, date)

/** A Bill's first Cycle, due on `dueOn`, expecting its amount. */
export async function firstCycle(write: Writer<Tables>, bill: { id: string; expected_minor: number }, dueOn: string) {
  await write.insert('cycle', { id: newId(), bill_id: bill.id, due_on: dueOn, scheduled_on: dueOn, expected_minor: bill.expected_minor, status: 'open', transaction_id: null })
}

/** CAT-24: a payment counts for a Cycle within five days of its due date. */
export const MATCH_DAYS = 5

/** CAT-24: within 20% of the expected amount; exactly it for a fixed Bill. An amount not known yet (0, as a new card's Bill) is not checked. */
const amountFits = (amountMinor: number, cycle: { expected_minor: number; fixed: number }) =>
  cycle.expected_minor === 0 || (cycle.fixed === 1 ? amountMinor === cycle.expected_minor : 5 * Math.abs(amountMinor - cycle.expected_minor) <= cycle.expected_minor)

/**
 * CAT-24, CAT-20, CAT-29: the open Cycles of the confirmed Bills a Transaction may pay, within five days of their due date. A
 * Payee's Bill: a payment from its Account to its Payee, or under its instruction, near the expected amount. A card's or a
 * loan's own: money into it, as a credit on it or a Transfer into it, near the expected amount. An Overdraft loan's interest:
 * any interest entry in it, a debit that is no Transfer (ADR 0003), whatever its amount. A Cycle a Member settled, or one
 * already paid, is never a candidate (CAT-26).
 */
export async function payable(write: Writer<Tables>, t: Pick<Tables['transaction'], 'id' | 'account_id' | 'on_date' | 'amount_minor' | 'direction' | 'payee_id' | 'refund_of'>) {
  // A refund pays no Bill, and a payment refunded in full is no payment (TXN-22, review finding 7).
  if (t.refund_of !== null) return []
  const refunded = await write.selectFrom('transaction').select((eb) => eb.fn.sum<number>('amount_minor').as('sum')).where('refund_of', '=', t.id).executeTakeFirst()
  if (Number(refunded?.sum ?? 0) >= t.amount_minor) return []
  const transfer = await transferOf(write, t.id)
  const into = transfer?.debit_id === t.id ? transfer.to_account_id : null
  const open = await write
    .selectFrom('cycle')
    .innerJoin('bill', 'bill.id', 'cycle.bill_id')
    .innerJoin('account', 'account.id', 'bill.account_id')
    .select(['cycle.id', 'cycle.due_on', 'cycle.expected_minor', 'bill.id as bill_id', 'bill.name', 'bill.kind', 'bill.fixed', 'bill.payee_id', 'bill.instruction', 'bill.account_id'])
    .where('bill.status', '=', 'confirmed')
    .where('bill.account_id', 'in', into ? [t.account_id, into] : [t.account_id])
    .where('cycle.status', '=', 'open')
    .where('cycle.set_by', '=', 'code')
    .where('cycle.due_on', '>=', shifted(t.on_date, -MATCH_DAYS))
    .where('cycle.due_on', '<=', shifted(t.on_date, MATCH_DAYS))
    .orderBy('cycle.due_on')
    .execute()
  if (!open.length) return []
  const instructions = await instructionsOf(write, t.id)
  const debitHere = (cycle: { account_id: string }) => cycle.account_id === t.account_id && t.direction === 'debit'
  const fits = open.filter((cycle) => {
    if (cycle.kind === 'interest') return debitHere(cycle) && !transfer
    if (cycle.kind === 'payee') return debitHere(cycle) && ((cycle.payee_id !== null && cycle.payee_id === t.payee_id) || (cycle.instruction !== null && instructions.includes(cycle.instruction))) && amountFits(t.amount_minor, cycle)
    const intoIt = cycle.account_id === t.account_id ? t.direction === 'credit' : into === cycle.account_id
    return intoIt && amountFits(t.amount_minor, cycle)
  })
  const allowed = await Promise.all(fits.map((cycle) => mayPay(write, cycle.bill_id, t.id)))
  return fits.filter((_, i) => allowed[i])
}

/**
 * ADR 0014: a payment may mark a Cycle paid only when everyone who sees the Bill sees every leg of the payment: the
 * Transaction, and for a Transfer, each Transfer it is a side of (seen only by who sees its debit, its credit and the Account
 * it went into), whether this Viewer sees that Transfer or not. A payment that is no Transfer must also be seen by nobody who
 * cannot see the Bill, so that what a Member is asked about it (CAT-13) never tells them of a Bill they cannot see (review
 * finding 2). Otherwise the Cycle stays as it is, for everyone. The one rule for matching, a Member's link and Review.
 */
export async function mayPay(write: Writer<Tables>, billId: string, transactionId: string) {
  const transfers = await write.linked('transfer', ['debit_id', 'credit_id'], transactionId)
  if (!transfers.length && !(await write.alsoSeen('transaction', transactionId, [{ table: 'bill', id: billId }]))) return false
  return write.alsoSeen('bill', billId, [{ table: 'transaction', id: transactionId }, ...transfers.map((id) => ({ table: 'transfer' as const, id }))])
}

/**
 * ADR 0014: Cycles paid by a payment that some who see their Bill can no longer see (an Account made Private, or given to
 * another Owner) open again, for code to match afresh. Paid with no payment is a Member's own word, and stays.
 */
export async function rechecked(write: Writer<Tables>) {
  const paid = await write.selectFrom('cycle').select(['id', 'bill_id', 'transaction_id']).where('status', '=', 'paid').where('transaction_id', 'is not', null).execute()
  for (const cycle of paid) {
    if (cycle.transaction_id && !(await mayPay(write, cycle.bill_id, cycle.transaction_id))) await write.update('cycle', cycle.id, { status: 'open', transaction_id: null, set_by: 'code' })
  }
}

/**
 * CAT-24: marks the one Cycle a payment pays as paid by it. A payment is a Transaction and, for a Transfer, its other side:
 * either leg may pay (a debit into a card, or the card's credit). What code had marked paid by either leg is opened again
 * first, so a payment that changed (merged, paired or unpaired) is matched afresh; a Member's choice stays (CAT-26).
 * Returns `ambiguous` when more than one Cycle fits, for the caller to ask a Member.
 */
export async function paying(write: Writer<Tables>, transactionId: string): Promise<'paid' | 'none' | 'ambiguous'> {
  const transfer = await transferOf(write, transactionId)
  const legs = [transactionId, ...[transfer?.debit_id, transfer?.credit_id].filter((id): id is string => typeof id === 'string' && id !== transactionId)]
  const rows = await write.selectFrom('transaction').select(['id', 'account_id', 'on_date', 'amount_minor', 'direction', 'payee_id', 'refund_of', 'member_set']).where('id', 'in', legs).execute()
  if (!rows.length) return 'none'
  // CAT-29: what is owed may have changed, so an Overdraft loan's interest is estimated again.
  for (const leg of rows) await estimated(write, leg.account_id)
  const marked = await write.selectFrom('cycle').select(['id', 'set_by', 'bill_id']).where('transaction_id', 'in', legs).execute()
  if (marked.some((cycle) => cycle.set_by === 'member')) return 'paid'
  // A leg some who see the Bill cannot see now joins the payment: the Cycle stays as everyone saw it (#49 review finding 4).
  for (const cycle of marked) if (!(await mayPay(write, cycle.bill_id, transactionId))) return 'paid'
  for (const cycle of marked) await write.update('cycle', cycle.id, { status: 'open', transaction_id: null })
  // A Member said it pays no Cycle (review finding 8).
  if (rows.some((leg) => { const set: string[] = JSON.parse(leg.member_set); return set.includes(PAYS_NONE) })) return 'none'
  const fits = new Map<string, string>()
  for (const leg of rows) for (const cycle of await payable(write, leg)) if (!fits.has(cycle.id)) fits.set(cycle.id, leg.id)
  if (fits.size > 1) return 'ambiguous'
  const [only] = fits
  if (!only) return 'none'
  await write.update('cycle', only[0], { status: 'paid', transaction_id: only[1] })
  return 'paid'
}

/** In a Transaction's `member_set`: a Member said it pays no Cycle, so code never matches it (CAT-26). */
export const PAYS_NONE = 'cycle'

/** CAT-24: after a Transfer is linked or unlinked, each of its legs is matched again as the payment it now is (review finding 5). */
export async function repaid(write: Writer<Tables>, transactionIds: readonly string[]) {
  for (const id of transactionIds) await paying(write, id)
}

/** CAT-24: the Cycles a Transaction may pay, as its Review item shows them, with their Bills' names. */
export async function payableCycles(write: Writer<Tables>, transactionId: string) {
  const t = await write.selectFrom('transaction').select(['id', 'account_id', 'on_date', 'amount_minor', 'direction', 'payee_id', 'refund_of']).where('id', '=', transactionId).executeTakeFirst()
  return t ? (await payable(write, t)).map((cycle) => ({ id: cycle.id, bill: cycle.name, dueOn: cycle.due_on, expectedMinor: cycle.expected_minor })) : []
}

/** Why a Member cannot link a payment to a Cycle (ADR 0014). */
export const NOT_SEEN_BY_ALL = 'Some who see this Bill cannot see that payment, or an Account it went through, so it cannot be shown paying it.'

/**
 * CAT-26: a Member marks a Cycle paid, by a Transaction or by none, skips it, or opens it again. Code never changes it after.
 * Undefined when the Viewer sees no such Cycle; a string says why not.
 */
export async function settleCycle(write: Writer<Tables>, cycleId: string, status: 'paid' | 'skipped' | 'open', transactionId: string | null): Promise<string | undefined | true> {
  const cycle = await write.selectFrom('cycle').select(['id', 'bill_id']).where('id', '=', cycleId).executeTakeFirst()
  if (!cycle) return undefined
  if (transactionId !== null) {
    if (!(await write.selectFrom('transaction').select('id').where('id', '=', transactionId).executeTakeFirst())) return 'There is no Transaction with that id.'
    if (!(await mayPay(write, cycle.bill_id, transactionId))) return NOT_SEEN_BY_ALL
    // One payment, one Cycle, as a Member says (review finding 8).
    if (await write.selectFrom('cycle').select('id').where('transaction_id', '=', transactionId).where('set_by', '=', 'member').where('id', '!=', cycle.id).executeTakeFirst()) return 'A Member has said that payment pays another Cycle.'
    // What code had marked paid by it is not, now that a Member says which Cycle it paid.
    for (const other of await write.selectFrom('cycle').select('id').where('transaction_id', '=', transactionId).where('set_by', '=', 'code').execute()) {
      await write.update('cycle', other.id, { status: 'open', transaction_id: null })
    }
  }
  await write.update('cycle', cycle.id, { status, transaction_id: status === 'paid' ? transactionId : null, set_by: 'member' })
  return true
}

/** The instruction ids the Captures behind a Transaction carry (CAT-17). */
async function instructionsOf(write: Writer<Tables>, transactionId: string) {
  const rows = await write
    .selectFrom('transaction_capture')
    .innerJoin('capture', 'capture.id', 'transaction_capture.capture_id')
    .select('capture.fields')
    .where('transaction_capture.transaction_id', '=', transactionId)
    .execute()
  const instructions = rows.map((row): AlertFields | null => (row.fields ? JSON.parse(row.fields) : null)).map((fields) => fields?.instruction)
  return [...new Set(instructions.filter((id) => id !== undefined))]
}

/**
 * The Bill on an Account, in any state, a dismissed one too (CAT-19): the one with this instruction id; else one for this
 * Payee, but never one under another known instruction id, which is a Bill of its own (review finding 10).
 */
const billFor = (write: Writer<Tables>, accountId: string, match: { instruction?: string | null; payeeId?: string | null }) =>
  write
    .selectFrom('bill')
    .select(['id', 'status', 'expected_minor'])
    .where('account_id', '=', accountId)
    .where((eb) =>
      eb.or([
        ...(match.instruction ? [eb('instruction', '=', match.instruction)] : []),
        ...(match.payeeId ? [eb.and([eb('payee_id', '=', match.payeeId), ...(match.instruction ? [eb('instruction', 'is', null)] : [])])] : []),
        eb.lit(false),
      ]),
    )
    .orderBy('id')
    .executeTakeFirst()

/** A confirmed Account: a Bill waits until an Account is confirmed, so it never rides on a proposal (TXN-7). */
const confirmed = (write: Writer<Tables>, accountId: string) => write.selectFrom('account').select('id').where('id', '=', accountId).where('proposed_for', 'is', null).executeTakeFirst()

/** CAT-19: a suggested Bill, unless the Account has one, in any state, for that instruction or Payee already. */
async function suggest(write: Writer<Tables>, bill: Pick<Tables['bill'], 'account_id' | 'kind' | 'name' | 'payee_id' | 'instruction' | 'expected_minor' | 'first_due' | 'fixed'>) {
  if (await billFor(write, bill.account_id, { instruction: bill.instruction, payeeId: bill.payee_id })) return
  await write.insert('bill', { id: newId(), every: 'month', every_days: null, status: 'suggested', rate_bp: null, ...bill })
}

/** CAT-17: a payment made under an instruction suggests its Bill, next due a month after it. */
export async function suggestedBy(write: Writer<Tables>, transactionId: string) {
  const t = await write.selectFrom('transaction').select(['account_id', 'on_date', 'amount_minor', 'direction', 'payee_id', 'description']).where('id', '=', transactionId).executeTakeFirst()
  if (t?.direction !== 'debit' || !(await confirmed(write, t.account_id))) return
  const [instruction] = await instructionsOf(write, transactionId)
  if (!instruction) return
  const name = t.payee_id ? (await write.selectFrom('payee').select('name').where('id', '=', t.payee_id).executeTakeFirst())?.name : undefined
  await suggest(write, { account_id: t.account_id, kind: 'payee', name: name ?? t.description ?? instruction, payee_id: t.payee_id, instruction, expected_minor: t.amount_minor, first_due: nextDue(t.on_date, { every: 'month', every_days: null }), fixed: 0 })
}

/** How far from a Cycle's due date an upcoming notice may move it (CAT-23). */
const RETIME_DAYS = 15

/**
 * CAP-19, CAT-17, CAT-23: an upcoming payment on a confirmed Account. It sets the amount and due date of its Bill's Cycle
 * near that date (or adds one), or those of its suggestion; with no Bill, it suggests one. Returns the Capture's status:
 *  while its Account is only proposed, so it is tried again.
 */
export async function upcoming(write: Writer<Tables>, accountId: string, fields: AlertFields & { amountMinor: number; date: string }): Promise<'merged' | 'new'> {
  if (!(await confirmed(write, accountId))) return 'new'
  const { instruction = null, description, amountMinor, date } = fields
  const payeeId = description && !(instruction && (await billFor(write, accountId, { instruction }))) ? (await payeeFor(write, description, { channel: 'merchant' }, await sideOf(write, accountId))).payeeId : null
  const bill = await billFor(write, accountId, { instruction, payeeId })
  if (!bill) {
    await suggest(write, { account_id: accountId, kind: 'payee', name: description ?? instruction ?? 'Upcoming payment', payee_id: payeeId, instruction, expected_minor: amountMinor, first_due: date, fixed: 0 })
  } else if (bill.status === 'suggested') {
    await write.update('bill', bill.id, { expected_minor: amountMinor, first_due: date })
  } else if (bill.status !== 'dismissed') {
    // A Cycle on that very day is the one it is about, paid or not: only its amount, while open, can change (review finding 10).
    const same = await write.selectFrom('cycle').select(['id', 'status', 'set_by']).where('bill_id', '=', bill.id).where('due_on', '=', date).executeTakeFirst()
    if (same) {
      if (same.status === 'open' && same.set_by === 'code') await write.update('cycle', same.id, { expected_minor: amountMinor })
      return 'merged'
    }
    const near = await write
      .selectFrom('cycle')
      .select(['id', 'due_on'])
      .where('bill_id', '=', bill.id)
      .where('status', '=', 'open')
      .where('set_by', '=', 'code')
      .where('due_on', '>=', shifted(date, -RETIME_DAYS))
      .where('due_on', '<=', shifted(date, RETIME_DAYS))
      .execute()
    const cycle = near.sort((a, b) => Math.abs(Date.parse(a.due_on) - Date.parse(date)) - Math.abs(Date.parse(b.due_on) - Date.parse(date)))[0]
    if (cycle) await write.update('cycle', cycle.id, { due_on: date, expected_minor: amountMinor })
    else if (!(await write.selectFrom('cycle').select('id').where('bill_id', '=', bill.id).where('scheduled_on', '=', date).executeTakeFirst())) {
      await firstCycle(write, { id: bill.id, expected_minor: amountMinor }, date)
    }
  }
  return 'merged'
}

/** CAT-19: a Member confirms a suggestion. Its first Cycle is on `dueOn`, else its own due date moved on by its schedule until today. */
export async function confirmSuggestion(write: Writer<Tables>, id: string, today: string, dueOn: string | undefined): Promise<string | undefined | true> {
  const bill = await write.selectFrom('bill').select(['id', 'expected_minor', 'first_due', 'every', 'every_days']).where('id', '=', id).where('status', '=', 'suggested').executeTakeFirst()
  if (!bill) return undefined
  const anchor = dueOn ?? bill.first_due
  if (!anchor) return 'Give its first due date, as dueOn.'
  // Its schedule keeps its anchor; the first Cycle is the first on it from today, unless the Member said which.
  const first = dueOn ?? (anchor >= today ? anchor : nextScheduled(anchor, bill, shifted(today, -1)))
  await write.update('bill', id, { status: 'confirmed', first_due: anchor })
  await firstCycle(write, bill, first)
  return true
}

/** CAT-18: how many payments, how far off a month apart, and how far apart in amount, make a repeated payment a Bill. */
export const REPEATS = 3
const MONTH_SLACK_DAYS = 4

const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / (24 * 60 * 60_000)

/** CAT-18: how far back repeated payments are looked for: a little over a year. */
const LOOK_BACK_DAYS = 400

/** Whether two amounts are within 20% of each other (CAT-18). */
const near = (a: number, b: number) => 5 * Math.max(a, b) <= 6 * Math.min(a, b)

/**
 * CAT-18: the latest run of at least three payments a month apart (within four days), with amounts within 20% of each
 * other, among one Payee's payments on one Account, oldest first. A payment of another amount between them (a deposit
 * beside the rent) does not break it; one of about the same amount does, as that is frequent buying, not a Bill.
 */
export function steadyRun<P extends { on_date: string; amount_minor: number }>(payments: readonly P[]): P[] {
  for (let end = payments.length - 1; end >= REPEATS - 1; end--) {
    const run = [payments[end]!]
    for (let i = end - 1; i >= 0; i--) {
      const payment = payments[i]!
      const amounts = [...run.map((p) => p.amount_minor), payment.amount_minor]
      if (daysBetween(nextDue(payment.on_date, { every: 'month', every_days: null }), run[0]!.on_date) <= MONTH_SLACK_DAYS && near(Math.max(...amounts), Math.min(...amounts))) run.unshift(payment)
    }
    if (run.length < REPEATS) continue
    const [low, high] = [Math.min(...run.map((p) => p.amount_minor)), Math.max(...run.map((p) => p.amount_minor))]
    const between = payments.filter((p) => !run.includes(p) && p.on_date >= run[0]!.on_date && p.on_date <= run.at(-1)!.on_date)
    if (!between.some((p) => near(p.amount_minor, low) || near(p.amount_minor, high))) return run
  }
  return []
}

/**
 * CAT-18: suggests a Bill for each Payee paid steadily from an Account the Viewer sees in the last thirteen months or so,
 * unless the Account has one for it already. Transfers, and payments refunded in full, are no payment to a Payee.
 */
export async function suggestRepeated(write: Writer<Tables>, today: string) {
  const payments = await write
    .selectFrom('transaction')
    .innerJoin('account', 'account.id', 'transaction.account_id')
    .innerJoin('payee', 'payee.id', 'transaction.payee_id')
    .select(['transaction.id', 'transaction.account_id', 'transaction.payee_id', 'transaction.currency', 'payee.name', 'transaction.on_date', 'transaction.amount_minor'])
    .select((eb) => eb.selectFrom('transaction as refund').whereRef('refund.refund_of', '=', 'transaction.id').select((r) => r.fn.sum<number>('refund.amount_minor').as('n')).as('refunded'))
    .where('account.proposed_for', 'is', null)
    .where('transaction.direction', '=', 'debit')
    .where('transaction.on_date', '>=', shifted(today, -LOOK_BACK_DAYS))
    .where('transaction.id', 'not in', write.selectFrom('transfer').select('debit_id'))
    // Final review, privacy 7: nor one still waiting on "Is this a Transfer?", as in spending.
    .where((eb) => eb.not(waitingOnTransfer(eb)))
    .orderBy('transaction.on_date')
    .orderBy('transaction.id')
    .execute()
  const byPayee = new Map<string, typeof payments>()
  for (const p of payments.filter((p) => Number(p.refunded ?? 0) < p.amount_minor)) {
    const key = `${p.account_id} ${p.payee_id} ${p.currency}`
    byPayee.set(key, [...(byPayee.get(key) ?? []), p])
  }
  for (const group of byPayee.values()) {
    const run = steadyRun(group)
    const last = run.at(-1)
    if (!last) continue
    const fixed = run.every((p) => p.amount_minor === last.amount_minor) ? 1 : 0
    await suggest(write, { account_id: last.account_id, kind: 'payee', name: last.name, payee_id: last.payee_id, instruction: null, expected_minor: last.amount_minor, first_due: nextDue(last.on_date, { every: 'month', every_days: null }), fixed })
  }
}

/** Most Cycles one Bill gets in a day, so a server that was off a long time catches up without end. */
const CATCH_UP = 60

/** CAT-22: each confirmed Bill the Viewer sees whose last Cycle is due before today gets its next ones, up to today. */
export async function rolledOver(write: Writer<Tables>, today: string) {
  const latest = await write
    .selectFrom('bill')
    .innerJoin('cycle', 'cycle.bill_id', 'bill.id')
    .select(['bill.id', 'bill.every', 'bill.every_days', 'bill.expected_minor', 'bill.first_due', (eb) => eb.fn.max('cycle.scheduled_on').as('last')])
    .where('bill.status', '=', 'confirmed')
    .groupBy('bill.id')
    .execute()
  for (const bill of latest) {
    // Each from the Bill's anchor, never from a date a notice moved (review finding 9).
    const anchor = bill.first_due ?? bill.last
    let due = bill.last
    for (let i = 0; due < today && i < CATCH_UP; i++) {
      due = nextScheduled(anchor, bill, due)
      await firstCycle(write, bill, due)
    }
  }
}

/** CAT-20, CAT-29: the Bill of its own each kind of Account has, and what it is called. */
const own: Partial<Record<AccountKind, readonly [BillKind, string]>> = { credit_card: ['card', 'bill'], loan: ['loan', 'EMI'], overdraft_loan: ['interest', 'interest'] }

/**
 * CAT-20, CAT-29: suggests the Bill of its own for each confirmed credit card, loan and Overdraft loan the Viewer sees that has
 * none in any state. Its due date and, but for interest, its amount come from the Member; an EMI is fixed.
 */
export async function suggestOwn(write: Writer<Tables>) {
  const accounts = await write
    .selectFrom('account')
    .select(['id', 'name', 'kind'])
    .where('proposed_for', 'is', null)
    .where('kind', 'in', ['credit_card', 'loan', 'overdraft_loan'])
    .where('id', 'not in', write.selectFrom('bill').select('account_id').where('kind', 'in', ['card', 'loan', 'interest']))
    .orderBy('id')
    .execute()
  for (const account of accounts) {
    const [kind, label] = own[account.kind] ?? []
    if (!kind) continue
    await write.insert('bill', { id: newId(), account_id: account.id, kind, name: `${account.name} ${label}`, payee_id: null, instruction: null, every: 'month', every_days: null, expected_minor: 0, fixed: kind === 'loan' ? 1 : 0, status: 'suggested', first_due: null, rate_bp: null })
    await estimated(write, account.id)
  }
}

/**
 * CAT-29: an Overdraft loan's interest Bill expects what is owed times the yearly rate divided by twelve, or the last charge
 * when no rate is known; so do its open Cycles, but those a Member settled. Worked out again whenever what is owed changes.
 * TXN-38: the rate kept on the Account, from its newest statement or a Member's limit, comes first; the Bill's own after it.
 * Nothing is owed, so no interest, while more is parked than owed (#49 review finding 10).
 */
export async function estimated(write: Writer<Tables>, accountId: string) {
  const stated = await write.selectFrom('account_limit').select('rate_bp').where('account_id', '=', accountId).where('rate_bp', 'is not', null).orderBy('on_date', 'desc').orderBy('id', 'desc').executeTakeFirst()
  const bills = await write.selectFrom('bill').select(['id', 'rate_bp']).where('account_id', '=', accountId).where('kind', '=', 'interest').where('status', '!=', 'dismissed').execute()
  for (const { id, rate_bp } of bills) {
    const bill = { id, rate_bp: stated?.rate_bp ?? rate_bp }
    const last = bill.rate_bp === null ? await write.selectFrom('transaction').select('amount_minor').where('account_id', '=', accountId).where('direction', '=', 'debit').where('id', 'not in', write.selectFrom('transfer').select('debit_id')).orderBy('on_date', 'desc').orderBy('id', 'desc').executeTakeFirst() : undefined
    const expected = bill.rate_bp === null ? last?.amount_minor : Math.round((Math.max(0, await owedOn(write, accountId)) * bill.rate_bp) / 120_000)
    if (expected === undefined || expected < 0) continue
    await write.update('bill', bill.id, { expected_minor: expected })
    for (const cycle of await write.selectFrom('cycle').select('id').where('bill_id', '=', bill.id).where('status', '=', 'open').where('set_by', '=', 'code').execute()) {
      await write.update('cycle', cycle.id, { expected_minor: expected })
    }
  }
}

/**
 * CAT-20: a card statement's printed total due is what its card's Bill expects, and what the first open Cycle code set
 * within a month after the statement's last day expects. A Cycle a Member settled keeps its amount.
 */
export async function statedDue(write: Writer<Tables>, accountId: string, to: string, dueMinor: number) {
  const bill = await write.selectFrom('bill').select('id').where('account_id', '=', accountId).where('kind', '=', 'card').where('status', '!=', 'dismissed').executeTakeFirst()
  if (!bill) return
  await write.update('bill', bill.id, { expected_minor: dueMinor })
  const cycle = await write
    .selectFrom('cycle')
    .select('id')
    .where('bill_id', '=', bill.id)
    .where('status', '=', 'open')
    .where('set_by', '=', 'code')
    .where('due_on', '>', to)
    .where('due_on', '<=', shifted(to, 31))
    .orderBy('due_on')
    .executeTakeFirst()
  if (cycle) await write.update('cycle', cycle.id, { expected_minor: dueMinor })
}

/**
 * CAT-24, CAT-26: a Transaction absorbed into another (TXN-12) hands on what it paid. A Member's link goes to the survivor,
 * unless the survivor holds one already; code's opens, for the survivor to be matched again (review finding 6).
 */
export async function handedOn(write: Writer<Tables>, fromId: string, intoId: string) {
  const intoHolds = (await write.selectFrom('cycle').select('id').where('transaction_id', '=', intoId).where('set_by', '=', 'member').executeTakeFirst()) !== undefined
  for (const cycle of await write.selectFrom('cycle').select(['id', 'set_by']).where('transaction_id', '=', fromId).execute()) {
    if (cycle.set_by === 'member' && !intoHolds) await write.update('cycle', cycle.id, { transaction_id: intoId })
    else await write.update('cycle', cycle.id, { status: 'open', transaction_id: null, set_by: 'code' })
  }
}
