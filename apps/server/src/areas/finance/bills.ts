import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { payeeFor, sideOf } from './categorising.ts'
import { shifted, type AlertFields } from './parsers/alert.ts'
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

/** The instruction ids the Captures behind a Transaction carry (CAT-17). */
async function instructionsOf(write: Writer<Tables>, transactionId: string) {
  const rows = await write
    .selectFrom('transaction_capture')
    .innerJoin('capture', 'capture.id', 'transaction_capture.capture_id')
    .select('capture.fields')
    .where('transaction_capture.transaction_id', '=', transactionId)
    .execute()
  return [...new Set(rows.flatMap((row) => (row.fields ? [(JSON.parse(row.fields) as AlertFields).instruction] : [])).filter((id) => id !== undefined))]
}

/** The Bill on an Account, in any state, a dismissed one too, with this instruction id or for this Payee (CAT-19). */
const billFor = (write: Writer<Tables>, accountId: string, match: { instruction?: string | null; payeeId?: string | null }) =>
  write
    .selectFrom('bill')
    .select(['id', 'status', 'expected_minor'])
    .where('account_id', '=', accountId)
    .where((eb) => eb.or([...(match.instruction ? [eb('instruction', '=', match.instruction)] : []), ...(match.payeeId ? [eb('payee_id', '=', match.payeeId)] : []), eb.lit(false)]))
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
    else if (!(await write.selectFrom('cycle').select('id').where('bill_id', '=', bill.id).where('due_on', '=', date).executeTakeFirst())) {
      await firstCycle(write, { id: bill.id, expected_minor: amountMinor }, date)
    }
  }
  return 'merged'
}

/** CAT-19: a Member confirms a suggestion. Its first Cycle is on `dueOn`, else its own due date moved on by its schedule until today. */
export async function confirmSuggestion(write: Writer<Tables>, id: string, today: string, dueOn: string | undefined): Promise<string | undefined | true> {
  const bill = await write.selectFrom('bill').select(['id', 'expected_minor', 'first_due', 'every', 'every_days']).where('id', '=', id).where('status', '=', 'suggested').executeTakeFirst()
  if (!bill) return undefined
  let first = dueOn ?? bill.first_due
  if (!first) return 'Give its first due date, as dueOn.'
  if (!dueOn) while (first < today) first = nextDue(first, bill)
  await write.update('bill', id, { status: 'confirmed', first_due: first })
  await firstCycle(write, bill, first)
  return true
}

/** CAT-18: how many payments, how far off a month apart, and how far apart in amount, make a repeated payment a Bill. */
export const REPEATS = 3
const MONTH_SLACK_DAYS = 4

const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / (24 * 60 * 60_000)

/**
 * CAT-18: the latest run of payments that are monthly within four days of each other, with amounts within 20% of each other.
 * `payments` are one Payee's on one Account, oldest first.
 */
export function steadyRun<P extends { on_date: string; amount_minor: number }>(payments: readonly P[]): P[] {
  const run: P[] = []
  for (const payment of [...payments].reverse()) {
    const later = run[0]
    if (later && daysBetween(nextDue(payment.on_date, { every: 'month', every_days: null }), later.on_date) > MONTH_SLACK_DAYS) break
    const amounts = [...run, payment].map((p) => p.amount_minor)
    if (5 * Math.max(...amounts) > 6 * Math.min(...amounts)) break
    run.unshift(payment)
  }
  return run
}

/** CAT-18: suggests a Bill for each Payee paid steadily from an Account the Viewer sees, unless the Account has one for it already. */
export async function suggestRepeated(write: Writer<Tables>) {
  const payments = await write
    .selectFrom('transaction')
    .innerJoin('account', 'account.id', 'transaction.account_id')
    .innerJoin('payee', 'payee.id', 'transaction.payee_id')
    .select(['transaction.account_id', 'transaction.payee_id', 'payee.name', 'transaction.on_date', 'transaction.amount_minor'])
    .where('account.proposed_for', 'is', null)
    .where('transaction.direction', '=', 'debit')
    .orderBy('transaction.on_date')
    .orderBy('transaction.id')
    .execute()
  const byPayee = new Map<string, typeof payments>()
  for (const p of payments) {
    const key = `${p.account_id} ${p.payee_id}`
    byPayee.set(key, [...(byPayee.get(key) ?? []), p])
  }
  for (const group of byPayee.values()) {
    const run = steadyRun(group)
    const last = run.at(-1)
    if (run.length < REPEATS || !last) continue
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
    .select(['bill.id', 'bill.every', 'bill.every_days', 'bill.expected_minor', (eb) => eb.fn.max('cycle.due_on').as('last')])
    .where('bill.status', '=', 'confirmed')
    .groupBy('bill.id')
    .execute()
  for (const bill of latest) {
    let due = bill.last
    for (let i = 0; due < today && i < CATCH_UP; i++) {
      due = nextDue(due, bill)
      await firstCycle(write, bill, due)
    }
  }
}
