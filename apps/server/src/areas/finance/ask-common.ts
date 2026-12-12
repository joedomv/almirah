import { grouped, type Asking, type ToolRun } from '../../core/core.ts'
import type { Tables } from './schema/tables.ts'

// What Finance's Ask tools share: limits, checks of their inputs, and how a record is named and linked (ASK-8, ASK-9, ASK-12).

export type FinanceTool = Asking<Tables>['tools'][number]

/** The most Transactions a result lists when rows are asked for, and the most groups (ASK-9, review finding 9). */
export const MAX_ROWS = 50
export const MAX_GROUPS = 50

const DAY = /^\d{4}-\d{2}-\d{2}$/
/** A day that exists: "2026-02-30" parses to another day, and "2026-12-32" to none. */
export const isDay = (value: unknown): value is string => {
  const time = typeof value === 'string' && DAY.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(String(value))
}

/** Where the app shows an Account, and with a Transaction, that row on it (review finding 14). */
export const accountPath = (accountId: string, transactionId?: string) => `/manage/account?id=${accountId}${transactionId ? `&transaction=${transactionId}` : ''}`

/** A Payee as the model is sent it: a business by its name; a person, or a name that may be one, by a stand-in (CAT-3). */
export const payeeOf = (row: { payee_id: string | null; payee_name: string | null; payee_kind: string | null }, run: ToolRun<Tables>) =>
  row.payee_id === null || row.payee_name === null ? null : row.payee_kind === 'business' ? run.label(row.payee_name) : run.payee(row.payee_id)

/** A Transaction as a link names it, for the Member only. */
export const transactionTitle = (row: { on_date: string; payee_name: string | null; amount_minor: number; currency: string }) => `${row.on_date} · ${row.payee_name ?? 'No Payee'} · ${grouped(row.amount_minor, row.currency)} ${row.currency}`

/** HLD-29: what a total that includes Holdings without a current price says, in the result and in every answer. */
export const staleNote = (stale: number, run: ToolRun<Tables>) => (stale ? [`It includes ${run.count(stale)} holding${stale === 1 ? '' : 's'} without a current price.`] : [])

/** Every tool's scope (ASK-6), as the model is told of it. */
export const scopeInput: FinanceTool['inputSchema'] = { description: 'Whose: "almirah" for the whole family, or a list of people by stand-in, such as ["Person A"].', anyOf: [{ const: 'almirah' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] }

/** The scope and day every value tool takes. */
export const valueInputs = {
  scope: scopeInput,
  on: { type: 'string', description: 'The day, YYYY-MM-DD; today when left out.' },
} satisfies NonNullable<FinanceTool['inputSchema']['properties']>

/** ASK-8: inputs the tool does not take, as the error to send back; undefined when there are none. */
export const unknownInputs = (extra: Record<string, unknown>) => (Object.keys(extra).length > 0 ? `Unknown inputs: ${Object.keys(extra).join(', ')}.` : undefined)

/** The scope's Persons and the day, checked (ASK-8); a string is the error to send back. */
export function scopeAndDay(input: Record<string, unknown>, run: ToolRun<Tables>) {
  const { scope, on, ...extra } = input
  const unknown = unknownInputs(extra)
  if (unknown) return unknown
  if (on !== undefined && !isDay(on)) return 'on must be a day, written YYYY-MM-DD.'
  if (typeof on === 'string' && on > run.today) return 'on must not be after today.'
  const persons = run.persons(scope)
  if (typeof persons === 'string') return persons
  return { persons, on: typeof on === 'string' ? on : run.today }
}

/** The longest period a tool reads at once, so no question makes one read years of records (review finding 8). */
export const MAX_SPAN_DAYS = 366
/** The error for a period longer than MAX_SPAN_DAYS, or undefined. */
export const tooLong = (from: string, to: string) => ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_SPAN_DAYS ? `from and to may be at most ${MAX_SPAN_DAYS} days apart; ask about a shorter period.` : undefined)
