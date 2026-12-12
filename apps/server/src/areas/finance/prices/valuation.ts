import { sql } from 'kysely'
import type { Writer } from '../../../core/visibility/visibility.ts'
import type { AccountKind, Tables } from '../schema/tables.ts'
import type { FeedName } from './feeds.ts'
import { weekdayBefore, weekdayOnOrBefore } from './days.ts'
import type { Rates } from '../spending.ts'
import { quotient, roundedOnce, safeMinor } from './decimal.ts'

// What Holdings and Accounts are worth on a day (HLD-13, HLD-16, HLD-18, HLD-29, HLD-30), worked out in code from what the
// reader sees, in the Home currency at that day's own rate. Used for today's total as it is read, and by the job that stores
// each day's values (HLD-22); both see only what their Viewer sees, through `scoped(viewer)`.

type Reader = Pick<Writer<Tables>, 'selectFrom'>

/** A debt counts against net worth (HLD-19). */
export const DEBTS: readonly AccountKind[] = ['credit_card', 'loan', 'overdraft_loan']

/** HLD-13, HLD-30: no current price; valued from its statement; not valued at all (left out of totals). */
export type Tag = 'no-current-price' | 'from-statement' | 'not-valued' | 'too-large'

/** HLD-16: a value no number holds exactly is never rounded to fit: the Holding says so, and is left out of totals. */
const TOO_LARGE: HoldingValue = { valueMinor: null, valuedOn: null, tag: 'too-large' }

export interface HoldingValue {
  /** In the Home currency; null when not valued. */
  valueMinor: number | null
  /** The day of the price, or of the statement, it is valued from. */
  valuedOn: string | null
  tag: Tag | null
}
export interface DayValue {
  valueMinor: number
  /** Holdings with no current price, valued from a statement, and not valued (an Account with no rate counts as one). */
  stale: number
  fromStatement: number
  unvalued: number
}

/** The last of a list sorted by `day` whose day is on or before `day`. */
function latest<T extends { day: string }>(sorted: readonly T[], day: string): T | undefined {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (sorted[mid]!.day <= day) low = mid + 1
    else high = mid
  }
  return low ? sorted[low - 1] : undefined
}

const grouped = <T, K>(rows: readonly T[], key: (row: T) => K) => {
  const groups = new Map<K, T[]>()
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row])
  return groups
}

/** Home-currency units for one unit of a currency, kept as a ratio of two exact decimals, so no inverse is ever rounded. */
type Ratio = { times: string; per: string }

/**
 * HLD-16: one unit of a currency in the Home currency on a day, as INR for it over INR for the Home currency: that day's rate,
 * or on a day without one (a weekend, a holiday) the last one published before it; null with none.
 */
async function ratiosOf(read: Reader, home: string, to: string) {
  const rates = await read.selectFrom('fx_rate').select(['currency', 'on_date as day', 'rate']).where('on_date', '<=', to).orderBy('on_date').execute()
  const byCurrency = grouped(rates, (rate) => rate.currency)
  return (currency: string, day: string): Ratio | null => {
    if (currency === home) return { times: '1', per: '1' }
    const inr = (of: string) => (of === 'INR' ? '1' : (latest(byCurrency.get(of) ?? [], day)?.rate ?? null))
    const [times, per] = [inr(currency), inr(home)]
    return times && per ? { times, per } : null
  }
}

/**
 * TXN-30: the same rates for spending, as one decimal: exact when the Home currency is INR; else the ratio to twelve places.
 * shortcut: spending rounds twice for a Home currency other than INR; widen `Rates` to a ratio if one is ever used.
 */
export async function ratesOf(read: Reader, home: string, to: string): Promise<Rates> {
  const ratio = await ratiosOf(read, home, to)
  return (currency, day) => {
    const r = ratio(currency, day)
    return r && (r.per === '1' ? r.times : quotient(r.times, r.per, 12))
  }
}

/**
 * Everything needed to value `accountIds` on any day up to `to`, read once. `today` decides what "current" means for a price:
 * on today, the last trading day's is current (today's file is published in the evening); on a past day, that day's own.
 */
export async function valuer(read: Reader, accountIds: readonly string[], to: string, today: string, home: string) {
  const ids = accountIds.length ? [...accountIds] : ['']
  const accounts = await read.selectFrom('account').select(['id', 'kind', 'currency']).where('id', 'in', ids).execute()
  const sets = await read.selectFrom('holding_set').select(['id', 'account_id', 'on_date as day']).where('account_id', 'in', ids).where('on_date', '<=', to).orderBy('on_date').orderBy('id').execute()
  const holdings = sets.length
    ? await read
        .selectFrom('holding')
        .innerJoin('instrument', 'instrument.id', 'holding.instrument_id')
        .select(['holding.id', 'holding.set_id', 'holding.instrument_id', 'holding.units', 'holding.value_minor', 'instrument.feed', 'instrument.currency'])
        .where('holding.set_id', 'in', sets.map((set) => set.id))
        .execute()
    : []
  const instrumentIds = [...new Set(holdings.map((holding) => holding.instrument_id))]
  const prices = instrumentIds.length ? await read.selectFrom('price').select(['instrument_id', 'on_date as day', 'price']).where('instrument_id', 'in', instrumentIds).where('on_date', '<=', to).orderBy('on_date').execute() : []
  const feeds = [...new Set(holdings.flatMap((holding) => (holding.feed ? [holding.feed] : [])))]
  const closed = feeds.length ? await read.selectFrom('price_day').select(['feed', 'on_date']).where('feed', 'in', feeds).where('open', '=', 0).where('on_date', '<=', to).execute() : []
  const snapshots = await read.selectFrom('balance_snapshot').select(['account_id', 'on_date as day', 'amount_minor', 'id']).where('account_id', 'in', ids).where('on_date', '<=', to).orderBy('on_date').orderBy(sql`source = 'member'`).orderBy('id').execute()
  const overdrafts = accounts.filter((account) => account.kind === 'overdraft_loan').map((account) => account.id)
  const moves = overdrafts.length ? await read.selectFrom('transaction').select(['account_id', 'on_date as day', 'amount_minor', 'direction']).where('account_id', 'in', overdrafts).where('on_date', '<=', to).orderBy('on_date').execute() : []
  const rateOn = await ratiosOf(read, home, to)

  const setsOf = grouped(sets, (set) => set.account_id)
  const holdingsOf = grouped(holdings, (holding) => holding.set_id)
  const pricesOf = grouped(prices, (price) => price.instrument_id)
  const closedOf = new Map([...grouped(closed, (day) => day.feed)].map(([feed, days]) => [feed, new Set(days.map((day) => day.on_date))]))
  const snapshotsOf = grouped(snapshots, (snapshot) => snapshot.account_id)
  const movesOf = grouped(moves, (move) => move.account_id)
  /** HLD-13: the trading day a feed's price must be from to be current on `day`; a feed's holidays are skipped. */
  const required = (feed: FeedName, day: string) => {
    let wanted = day === today ? weekdayBefore(day) : weekdayOnOrBefore(day)
    const holidays = closedOf.get(feed)
    for (let i = 0; i < 30 && holidays?.has(wanted); i++) wanted = weekdayBefore(wanted)
    return wanted
  }

  const holdingOn = (holding: (typeof holdings)[number], setDay: string, day: string): HoldingValue => {
    const price = latest(pricesOf.get(holding.instrument_id) ?? [], day)
    const rate = rateOn(holding.currency, day)
    if (price && rate) {
      const stale = holding.feed !== null && price.day < required(holding.feed, day)
      const value = safeMinor(roundedOnce([holding.units, price.price, rate.times, '100'], rate.per))
      return value === null ? TOO_LARGE : { valueMinor: value, valuedOn: price.day, tag: stale ? 'no-current-price' : null }
    }
    // HLD-30: no price (no feed covers it, or none yet): the value its statement printed.
    if (holding.value_minor !== null && rate) {
      const value = safeMinor(roundedOnce([String(holding.value_minor), rate.times], rate.per))
      return value === null ? TOO_LARGE : { valueMinor: value, valuedOn: setDay, tag: 'from-statement' }
    }
    return { valueMinor: null, valuedOn: null, tag: 'not-valued' }
  }

  return {
    /** Each Holding of a set, valued on `day`. */
    holdings(setId: string, setDay: string, day: string) {
      return new Map((holdingsOf.get(setId) ?? []).map((holding) => [holding.id, holdingOn(holding, setDay, day)]))
    },
    /**
     * HLD-16, HLD-18: what an Account adds to net worth on `day`, or undefined before anything dated tells its value. An
     * Account with Holdings by its latest set on or before the day; any other by its latest Balance snapshot, and an
     * Overdraft loan by that plus what was drawn less what was paid in since (TXN-32). A debt below zero.
     */
    account(accountId: string, day: string): DayValue | undefined {
      const account = accounts.find((one) => one.id === accountId)
      if (!account) return undefined
      const sign = DEBTS.includes(account.kind) ? -1 : 1
      const set = latest(setsOf.get(accountId) ?? [], day)
      if (set) {
        const value: DayValue = { valueMinor: 0, stale: 0, fromStatement: 0, unvalued: 0 }
        let sum = 0n
        for (const holding of this.holdings(set.id, set.day, day).values()) {
          if (holding.valueMinor === null) value.unvalued++
          else sum += BigInt(sign * holding.valueMinor)
          if (holding.tag === 'no-current-price') value.stale++
          if (holding.tag === 'from-statement') value.fromStatement++
        }
        // Holdings each held exactly may still add up past what a number holds: then the Account is not valued.
        const total = safeMinor(sum)
        return total === null ? { valueMinor: 0, stale: value.stale, fromStatement: value.fromStatement, unvalued: value.unvalued + 1 } : { ...value, valueMinor: total }
      }
      const snapshot = latest(snapshotsOf.get(accountId) ?? [], day)
      if (!snapshot) return undefined
      const since = account.kind === 'overdraft_loan' ? (movesOf.get(accountId) ?? []).filter((move) => move.day > snapshot.day && move.day <= day) : []
      const amount = since.reduce((sum, move) => sum + (move.direction === 'debit' ? move.amount_minor : -move.amount_minor), snapshot.amount_minor)
      const rate = rateOn(account.currency, day)
      if (!rate) return { valueMinor: 0, stale: 0, fromStatement: 0, unvalued: 1 }
      const value = safeMinor(BigInt(sign) * roundedOnce([String(amount), rate.times], rate.per))
      return value === null ? { valueMinor: 0, stale: 0, fromStatement: 0, unvalued: 1 } : { valueMinor: value, stale: 0, fromStatement: 0, unvalued: 0 }
    },
  }
}
