import { newId } from '../../core/db/id.ts'
import type { Writer } from '../../core/visibility/visibility.ts'
import { shifted } from './parsers/alert.ts'
import { roundedOnce, safeMinor } from './prices/decimal.ts'
import type { HoldingValue } from './prices/valuation.ts'
import { returnsOf, scaled, type Movement, type Returns, type Stated } from './returns.ts'
import type { Tables } from './schema/tables.ts'

// HLD-17: each Holding's cost and return, from the investment Transactions the Viewer sees on its Account, in the Home
// currency at each Transaction's own day's rate (#57). Read through the Viewer's scope, so it is theirs alone. Every state
// that is not a figure is a typed value with its words, for the screens and for Ask (#61) to pass on as they are.

type Reader = Pick<Writer<Tables>, 'selectFrom'>

/** The `content_hash` of a Holding set worked out from an Account's investment Transactions rather than read from a statement. */
export const FROM_TRANSACTIONS = 'from investment Transactions'

/** Where a Holding's units come from: a statement; emails a Member (or the Cross-check) confirmed; emails no one has checked. */
export type UnitsFrom = 'statement' | 'confirmed' | 'unchecked'

/** Review findings 3, 14: said of every figure that uses units worked out from emails, until they are confirmed. */
export const UNCHECKED = 'Worked out from emails; not checked'
export const UNCHECKED_XIRR = 'Not shown until the units are confirmed.'
/** INDmoney states dividends only as a month's total on the Account, so a US Holding's XIRR leaves them out (HLD-7). */
export const EXCLUDING_DIVIDENDS = 'dividends kept on the Account'

export type HoldingReturns = Omit<Returns, 'xirr'> & {
  units: UnitsFrom
  xirr: Stated<{ rate: number; excluding: string | null }>
  /** Some cost was stated in rupees and its dollar cost is worked out at the day's rate (an SIP instalment). */
  derived: boolean
  /** The day the INDmoney Cross-check first disagreed with these units, with no trade since (#59 review finding 10). */
  disagreesSince: string | null
}

/** A Holding as `holdingsOf` reads it: enough to find its Transactions, and where its set came from. */
export interface Held {
  id: string
  account_id: string
  instrument_id: string
  folio: string | null
  units: string
  content_hash: string
  on_date: string
}

/** The Transactions behind one Holding: its Account and Instrument, and for a folio, that folio's. */
export const transactionsOf = (read: Reader, held: Pick<Held, 'account_id' | 'instrument_id' | 'folio'>, to?: string) =>
  read
    .selectFrom('investment_transaction')
    .select(['id', 'on_date', 'kind', 'units', 'amount_minor', 'currency', 'description', 'note', 'source'])
    .where('account_id', '=', held.account_id)
    .where('instrument_id', '=', held.instrument_id)
    .$if(held.folio !== null, (q) => q.where('folio', '=', held.folio))
    .$if(to !== undefined, (q) => q.where('on_date', '<=', to!))
    .orderBy('on_date')
    .orderBy('id')
    .execute()

const weekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())

/**
 * Review finding 13: INR for one unit of a currency on a day, for an investment's own flow: that day's rate. A weekend takes
 * the weekday before it; a weekday with no rate is a holiday only when a rate is kept on both sides of it (#57's rule), and
 * takes the last one before; a weekday with none after it yet is not known, never carried forward.
 */
async function dayRates(read: Reader, to: string) {
  const rows = await read.selectFrom('fx_rate').select(['currency', 'on_date', 'rate']).orderBy('on_date').execute()
  const of = new Map<string, { on_date: string; rate: string }[]>()
  for (const row of rows) of.set(row.currency, [...(of.get(row.currency) ?? []), row])
  return (currency: string, day: string): string | null => {
    if (currency === 'INR') return '1'
    const kept = of.get(currency) ?? []
    let wanted = day
    while (weekend(wanted)) wanted = shifted(wanted, -1)
    const exact = kept.find((row) => row.on_date === wanted)
    if (exact) return exact.rate
    const before = kept.filter((row) => row.on_date < wanted).at(-1)
    const after = kept.some((row) => row.on_date > wanted && row.on_date <= to)
    return before && after ? before.rate : null
  }
}

/** Each Transaction as a Movement in the Home currency, at its own day's rate as an exact ratio; with no rate, not known. */
export async function movementsOf(read: Reader, transactions: Awaited<ReturnType<typeof transactionsOf>>, home: string, to: string): Promise<Movement[]> {
  const rate = await dayRates(read, to)
  return transactions.map((t) => {
    const times = t.amount_minor === null ? null : rate(t.currency, t.on_date)
    const per = rate(home, t.on_date)
    return { day: t.on_date, kind: t.kind, units: t.units, minor: times === null || per === null ? null : safeMinor(roundedOnce([String(t.amount_minor), times], per)) }
  })
}

/**
 * Review findings 3, 14: units worked out from emails are confirmed on a day when a check that day or later says exactly
 * these units, and nothing has moved since it; a later trade makes them unchecked again.
 */
export async function unitsFrom(read: Reader, held: Pick<Held, 'account_id' | 'instrument_id' | 'units' | 'content_hash'>, day: string): Promise<UnitsFrom> {
  if (held.content_hash !== FROM_TRANSACTIONS) return 'statement'
  const check = await read.selectFrom('units_check').select(['on_date', 'units']).where('account_id', '=', held.account_id).where('instrument_id', '=', held.instrument_id).where('on_date', '<=', day).orderBy('on_date', 'desc').executeTakeFirst()
  const moved = await read.selectFrom('investment_transaction').select('on_date').where('account_id', '=', held.account_id).where('instrument_id', '=', held.instrument_id).where('on_date', '<=', day).orderBy('on_date', 'desc').executeTakeFirst()
  return check && (!moved || check.on_date >= moved.on_date) && scaled(check.units) === scaled(held.units) ? 'confirmed' : 'unchecked'
}

/**
 * #59 review finding 10: the day the Cross-check began to disagree with units worked out from emails: the earliest of the
 * newest unbroken run of its disagreeing checks, with no trade and no agreeing check after it began. Null otherwise.
 */
export async function disagreesSince(read: Reader, held: Pick<Held, 'account_id' | 'instrument_id' | 'units' | 'content_hash'>, day: string) {
  if (held.content_hash !== FROM_TRANSACTIONS) return null
  const checks = await read.selectFrom('units_check').select(['on_date', 'units', 'source']).where('account_id', '=', held.account_id).where('instrument_id', '=', held.instrument_id).where('on_date', '<=', day).orderBy('on_date', 'desc').orderBy('id', 'desc').execute()
  const moved = await read.selectFrom('investment_transaction').select('on_date').where('account_id', '=', held.account_id).where('instrument_id', '=', held.instrument_id).where('on_date', '<=', day).orderBy('on_date', 'desc').executeTakeFirst()
  let since: string | null = null
  for (const check of checks) {
    if ((moved && check.on_date < moved.on_date) || check.source !== 'cross-check' || scaled(check.units) === scaled(held.units)) break
    since = check.on_date
  }
  return since
}

/**
 * #59 review finding 10: the Cross-check saw other units than the emails worked out, on `onDate`. Kept as a check of its
 * own beside any earlier agreement (history), once a day; `unitsFrom` then reads the Holding as not checked.
 */
export async function disagreed(write: Writer<Tables>, { accountId, instrumentId, onDate, units }: { accountId: string; instrumentId: string; onDate: string; units: string }) {
  const set = await write.selectFrom('holding_set').select('content_hash').where('account_id', '=', accountId).where('on_date', '<=', onDate).orderBy('on_date', 'desc').executeTakeFirst()
  if (set?.content_hash !== FROM_TRANSACTIONS) return
  const same = await write.selectFrom('units_check').select('id').where('account_id', '=', accountId).where('instrument_id', '=', instrumentId).where('on_date', '=', onDate).where('units', '=', units).where('source', '=', 'cross-check').executeTakeFirst()
  if (!same) await write.insert('units_check', { id: newId(), account_id: accountId, instrument_id: instrumentId, on_date: onDate, units, source: 'cross-check' })
}

/**
 * Review findings 3, 14, and the function the INDmoney Cross-check (#59) calls when it agrees: the units of an Instrument an
 * Account's emails worked out were right on a day. Refused (false) unless they are exactly the units recorded that day.
 */
export async function confirmUnits(write: Writer<Tables>, { accountId, instrumentId, onDate, units, source }: { accountId: string; instrumentId: string; onDate: string; units: string; source: 'member' | 'cross-check' }) {
  const set = await write.selectFrom('holding_set').select(['id', 'content_hash']).where('account_id', '=', accountId).where('on_date', '<=', onDate).orderBy('on_date', 'desc').executeTakeFirst()
  if (set?.content_hash !== FROM_TRANSACTIONS) return false
  const holding = await write.selectFrom('holding').select('units').where('set_id', '=', set.id).where('instrument_id', '=', instrumentId).executeTakeFirst()
  if (!holding || scaled(holding.units) !== scaled(units)) return false
  await write.insert('units_check', { id: newId(), account_id: accountId, instrument_id: instrumentId, on_date: onDate, units: holding.units, source })
  return true
}

/** Review finding 4: the first days between two statements read for an Account, up to `day`, that no statement covers. */
async function gapOf(read: Reader, accountId: string, day: string) {
  const sets = await read.selectFrom('holding_set').select(['from_date', 'on_date']).where('account_id', '=', accountId).where('from_date', 'is not', null).where('on_date', '<=', day).orderBy('on_date').execute()
  for (const [i, set] of sets.entries()) {
    const next = sets[i + 1]
    if (next && next.from_date! > shifted(set.on_date, 1)) return { from: shifted(set.on_date, 1), to: shifted(next.from_date!, -1) }
  }
  return undefined
}

/** HLD-17: the returns of each Holding on `day`, worth what `values` says, keyed by the Holding's id. */
export async function returnsFor(read: Reader, rows: readonly Held[], values: ReadonlyMap<string, HoldingValue>, day: string, home: string) {
  const all = new Map<string, HoldingReturns>()
  for (const row of rows) {
    const transactions = await transactionsOf(read, row, day)
    const movements = await movementsOf(read, transactions, home, day)
    const worked = returnsOf(movements, row.units, values.get(row.id)?.valueMinor ?? null, day)
    const units = await unitsFrom(read, row, day)
    const since = units === 'unchecked' ? await disagreesSince(read, row, day) : null
    const gap = await gapOf(read, row.account_id, day)
    const derived = transactions.some((t) => t.note !== null)
    if (gap) {
      const not = { not: `No statement was read for ${gap.from} to ${gap.to}, so its cost and return are not worked out.`, because: 'gap' as const }
      all.set(row.id, { ...worked, cost: not, gain: not, xirr: not, units, derived, disagreesSince: since })
      continue
    }
    const xirr = units === 'unchecked' ? { not: since ? `INDmoney disagrees with these units since ${since}.` : UNCHECKED_XIRR, because: 'unchecked' as const } : 'rate' in worked.xirr ? { rate: worked.xirr.rate, excluding: units === 'confirmed' ? EXCLUDING_DIVIDENDS : null } : worked.xirr
    all.set(row.id, { ...worked, xirr, units, derived, disagreesSince: since })
  }
  return all
}
