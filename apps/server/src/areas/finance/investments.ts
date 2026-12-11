import type { Writer } from '../../core/visibility/visibility.ts'
import { roundedOnce, safeMinor } from './prices/decimal.ts'
import { ratesOf, type HoldingValue } from './prices/valuation.ts'
import { returnsOf, type Movement, type Returns } from './returns.ts'
import type { Tables } from './schema/tables.ts'

// HLD-17: each Holding's cost and return, from the investment Transactions the Viewer sees on its Account, in the Home
// currency at each Transaction's own day's rate (#57). Read through the Viewer's scope, so it is theirs alone.

type Reader = Pick<Writer<Tables>, 'selectFrom'>

/** A Holding as `holdingsOf` reads it: enough to find its Transactions. */
export interface Held {
  id: string
  account_id: string
  instrument_id: string
  folio: string | null
  units: string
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

/** Each Transaction as a Movement in the Home currency; an amount with no rate for its day is not known. */
export async function movementsOf(read: Reader, transactions: Awaited<ReturnType<typeof transactionsOf>>, home: string, to: string): Promise<Movement[]> {
  const rate = await ratesOf(read, home, to)
  return transactions.map((t) => {
    const r = t.amount_minor === null ? null : rate(t.currency, t.on_date)
    return { day: t.on_date, kind: t.kind, units: t.units, minor: r === null ? null : safeMinor(roundedOnce([String(t.amount_minor), r], '1')) }
  })
}

export type HoldingReturns = Returns & { derived: boolean }

/** HLD-17: the returns of each Holding on `day`, worth what `values` says, keyed by the Holding's id. */
export async function returnsFor(read: Reader, rows: readonly Held[], values: ReadonlyMap<string, HoldingValue>, day: string, home: string) {
  const all = new Map<string, HoldingReturns>()
  for (const row of rows) {
    const transactions = await transactionsOf(read, row, day)
    const movements = await movementsOf(read, transactions, home, day)
    all.set(row.id, { ...returnsOf(movements, row.units, values.get(row.id)?.valueMinor ?? null, day), derived: transactions.some((t) => t.note !== null) })
  }
  return all
}
