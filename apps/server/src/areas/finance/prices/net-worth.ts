import { SafeError } from '../../../core/core.ts'
import { FROM_TRANSACTIONS, unitsFrom } from '../investments.ts'
import type { Scoped } from '../../../core/visibility/visibility.ts'
import type { Tables } from '../schema/tables.ts'
import { addDays } from './days.ts'
import { safeMinor } from './decimal.ts'
import { valuer } from './valuation.ts'

/** A total no number holds exactly (HLD-16): it is never rounded to fit. */
export class TooLarge extends SafeError {}
/** A sum of minor units as a number, refused (TooLarge) when no number holds it exactly. */
export const exact = (sum: bigint) => {
  const value = safeMinor(sum)
  if (value === null) throw new TooLarge('Net worth is too large to show exactly.')
  return value
}

/** How far back the trend goes when no `from` is given. */
export const TREND_DAYS = 365

/** Review finding 3: how many Holdings of these Accounts' newest sets on or before `day` are worked out from emails and unchecked. */
export async function uncheckedIn(scoped: Pick<Scoped<Tables>, 'selectFrom'>, accountIds: readonly string[], day: string) {
  if (!accountIds.length) return 0
  const sets = await scoped.selectFrom('holding_set').select(['id', 'account_id', 'content_hash']).where('account_id', 'in', [...accountIds]).where('on_date', '<=', day).orderBy('on_date').orderBy('id').execute()
  const newest = [...new Map(sets.map((set) => [set.account_id, set])).values()].filter((set) => set.content_hash === FROM_TRANSACTIONS)
  let count = 0
  for (const set of newest) {
    for (const holding of await scoped.selectFrom('holding').select(['instrument_id', 'units']).where('set_id', '=', set.id).execute()) {
      if ((await unitsFrom(scoped, { ...holding, account_id: set.account_id, content_hash: set.content_hash }, day)) === 'unchecked') count++
    }
  }
  return count
}

/**
 * HLD-19 to HLD-21, HLD-29, HLD-34: net worth as the Viewer sees it, in the Home currency: the Accounts they see that count in
 * household totals, of the scope's Owners (`persons`; the Almirah's own only when no scope is given). Today's is worked out
 * as it is read; a past day's, and each day of the trend, is the sum of the values stored for that day, so a recalculation
 * shows at once for everyone who sees the Account.
 */
export async function netWorthOf(scoped: Pick<Scoped<Tables>, 'selectFrom' | 'hidesAny'>, { persons, on, from }: { persons?: string[] | undefined; on?: string | undefined; from?: string | undefined }, today: string, home: string) {
  const seen = await scoped.selectFrom('account').select(['id', 'owner_id', 'in_totals']).where('proposed_for', 'is', null).execute()
  const counted = seen.filter((account) => account.in_totals && (!persons || persons.includes(account.owner_id ?? ''))).map((account) => account.id)
  const stored = (since: string, until: string) =>
    counted.length && since <= until
      ? scoped
          .selectFrom('account_value')
          .select((eb) => ['on_date', eb.cast<string>(eb.fn.sum('value_minor'), 'text').as('value'), eb.fn.sum<number>('stale').as('stale'), eb.fn.sum<number>('from_statement').as('from_statement'), eb.fn.sum<number>('unvalued').as('unvalued')])
          .where('account_id', 'in', counted)
          .where('on_date', '>=', since)
          .where('on_date', '<=', until)
          .groupBy('on_date')
          .orderBy('on_date')
          .execute()
      : Promise.resolve([])

  const day = on ?? today
  let total = { totalMinor: 0, stale: 0, fromStatement: 0, unvalued: 0 }
  if (day >= today) {
    const value = await valuer(scoped, counted, today, today, home)
    let sum = 0n
    for (const id of counted) {
      const account = value.account(id, today)
      if (!account) continue
      sum += BigInt(account.valueMinor)
      total = { ...total, stale: total.stale + account.stale, fromStatement: total.fromStatement + account.fromStatement, unvalued: total.unvalued + account.unvalued }
    }
    total.totalMinor = exact(sum)
  } else {
    const [row] = await stored(day, day)
    if (row) total = { totalMinor: exact(BigInt(row.value)), stale: Number(row.stale), fromStatement: Number(row.from_statement), unvalued: Number(row.unvalued) }
  }
  // Summed by SQLite in 64-bit integers, read as text, so a sum past what a number holds is refused, not rounded.
  const trend = (await stored(from ?? addDays(today, -TREND_DAYS), addDays(today, -1))).map((row) => ({ day: row.on_date, valueMinor: exact(BigInt(row.value)) }))
  return {
    onDate: day,
    currency: home,
    ...total,
    // Review finding 3: Holdings in this total worked out from emails that no one has checked, said beside it.
    unchecked: await uncheckedIn(scoped, counted, day),
    trend: day >= today ? [...trend, { day: today, valueMinor: total.totalMinor }] : trend,
    // HLD-21: only a hidden Account that would be in this very total, of this scope and counted in totals, is said.
    asVisibleToYou: await scoped.hidesAny('account', { in_totals: [1], ...(persons && { owner_id: persons }) }),
    // APP-31: whether the Viewer sees any Account at all, whatever the scope, so Home says how to begin until one exists.
    hasAccounts: seen.length > 0,
  }
}
