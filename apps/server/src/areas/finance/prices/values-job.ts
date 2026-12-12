import { newId } from '../../../core/db/id.ts'
import type { Scoped, Writer } from '../../../core/visibility/visibility.ts'
import type { Tables } from '../schema/tables.ts'
import { addDays, daysBetween } from './days.ts'
import { valuer } from './valuation.ts'

// HLD-22, HLD-32, HLD-34: each Account's value, stored once a day, worked out again from the day any fact behind it changed.
// The triggers of migration 0033 note that day in `value_due`, whoever wrote the fact; this job, as each Member, does the work
// for the Accounts that Member sees, a bounded stretch of days at a time, and carries on at its next run where it stopped.

export const VALUES_EVERY_MS = 60 * 60_000
/** The days one run works out for one Account; the rest wait for the next run. */
export const DAYS_PER_RUN = 400

export const storedValues = (today: () => string, home: () => Promise<string>) => async (scoped: Scoped<Tables>, late: () => boolean = () => false) => {
  const day = today()
  const currency = await home()
  const accounts = await scoped.selectFrom('account').select('id').where('proposed_for', 'is', null).orderBy('id').execute()
  for (const { id } of accounts) {
    // Health 2: past the run's deadline, the rest go on behind other work.
    if (late()) return 'more' as const
    await scoped.transaction((write) => revalued(write, id, day, currency))
  }
}

/**
 * One Account: from the day it is due (or from its newest stored day, so a day stored as today is worked out again once it is
 * past, when its own prices count: HLD-13), on to today, at most DAYS_PER_RUN days. Inside one transaction, so a fact written
 * meanwhile waits for it and makes the Account due again after.
 */
async function revalued(write: Writer<Tables>, accountId: string, today: string, home: string) {
  const due = await write.selectFrom('value_due').select(['id', 'from_date']).where('account_id', '=', accountId).executeTakeFirst()
  const newest = (await write.selectFrom('account_value').select('on_date').where('account_id', '=', accountId).orderBy('on_date', 'desc').executeTakeFirst())?.on_date
  const facts = await Promise.all([
    write.selectFrom('holding_set').select('on_date').where('account_id', '=', accountId).orderBy('on_date').executeTakeFirst(),
    write.selectFrom('balance_snapshot').select('on_date').where('account_id', '=', accountId).orderBy('on_date').executeTakeFirst(),
  ])
  const first = facts.flatMap((fact) => (fact ? [fact.on_date] : [])).sort()[0]
  const wanted = [due?.from_date, newest].filter((d): d is string => d !== undefined).sort()[0] ?? first
  if (!first || !wanted) {
    // Nothing dated tells its value any more (its last value deleted): no day has one (review finding 7).
    for (const row of await write.selectFrom('account_value').select('id').where('account_id', '=', accountId).execute()) await write.delete('account_value', row.id)
    if (due) await write.delete('value_due', due.id)
    return
  }
  const from = wanted < first ? first : wanted
  const to = addDays(from, DAYS_PER_RUN - 1) < today ? addDays(from, DAYS_PER_RUN - 1) : today
  const value = await valuer(write, [accountId], to, today, home)
  // What is stored for these days, and, when starting at the first fact, for any day before it (its earliest fact removed).
  const stored = new Map((await write.selectFrom('account_value').selectAll().where('account_id', '=', accountId).where('on_date', '>=', from === first ? '0000-01-01' : from).where('on_date', '<=', to).execute()).map((row) => [row.on_date, row]))
  for (const day of from > to ? [] : daysBetween(from, to)) {
    const worth = value.account(accountId, day)
    const row = stored.get(day)
    stored.delete(day)
    if (!worth) {
      if (row) await write.delete('account_value', row.id)
      continue
    }
    const fields = { value_minor: worth.valueMinor, stale: worth.stale, from_statement: worth.fromStatement, unvalued: worth.unvalued }
    if (!row) await write.insert('account_value', { id: newId(), account_id: accountId, on_date: day, ...fields })
    else if (row.value_minor !== fields.value_minor || row.stale !== fields.stale || row.from_statement !== fields.from_statement || row.unvalued !== fields.unvalued) await write.update('account_value', row.id, fields)
  }
  // Stored days before the Account's first fact, as when the fact that began it was removed.
  for (const row of stored.values()) if (row.on_date < from) await write.delete('account_value', row.id)
  if (to >= today) {
    if (due) await write.delete('value_due', due.id)
  } else if (due) await write.update('value_due', due.id, { from_date: addDays(to, 1) })
  else await write.insert('value_due', { id: accountId, account_id: accountId, from_date: addDays(to, 1) })
}
