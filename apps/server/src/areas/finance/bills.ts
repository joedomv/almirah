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
