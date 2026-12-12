import type { Db } from '../db/open.ts'
import { newId } from '../db/id.ts'
import pricesFile from './prices.json' with { type: 'json' }

// ASK-24: the monthly spending cap for cloud models. Each call is priced from the usage its provider reports, at the rates
// in `prices.json`; a count that is missing or not a whole number of tokens is taken at its worst case. Before a call is
// sent its worst case is held, in the same transaction that admits it under the cap, so a stop or a failed write leaves it
// counted at its worst case (review finding 3). Spend is kept per job and day in the Almirah's time zone.

/** Rates in US dollars per million tokens: a dollar per million tokens is a millionth of a dollar per token. */
export interface Price {
  input: number
  output: number
}
interface Prices {
  updated: string
  models: Record<string, Price>
  unlisted: Price
}

/** The cap until a Full Member sets one: $10 a month (open question 1's proposal). */
export const DEFAULT_CAP_MICROS = 10_000_000
const CAP_KEY = 'spend-cap-micros'
const DEAREST_KEY = 'priced-at-dearest'

/** Tokens one call used, as its provider reported them: untrusted. */
export interface Usage {
  inputTokens?: unknown
  outputTokens?: unknown
}
/**
 * How a held call ended: what the provider said it used; `unbilled`, a definite refusal or a failure before anything was
 * sent; `unknown`, anything else, counted at its worst case (review finding 4).
 */
export type Outcome = Usage | 'unbilled' | 'unknown'
/** Why a cloud call was not admitted: the cap, a price table that cannot be used, a model with no price, or a Model trial's allowance. */
export type Refusal = 'cap' | 'prices' | 'unpriced' | 'allowance'

const isRate = (rate: unknown): rate is number => typeof rate === 'number' && Number.isFinite(rate) && rate >= 0
const isPrice = (price: unknown): price is Price => typeof price === 'object' && price !== null && 'input' in price && 'output' in price && isRate(price.input) && isRate(price.output)

/** The table as `prices.json` must be, or why it cannot be used (review finding 5): no cloud call is made with a bad one. */
export function checkedPrices(table: unknown): Prices | string {
  if (typeof table !== 'object' || table === null || !('models' in table) || !('unlisted' in table) || !('updated' in table)) return 'it needs "updated", "models" and "unlisted".'
  const { models, unlisted, updated } = table
  if (typeof updated !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(updated)) return '"updated" must be a day, written YYYY-MM-DD.'
  if (!isPrice(unlisted)) return '"unlisted" needs an input and an output rate, each a number of dollars, 0 or more.'
  if (typeof models !== 'object' || models === null) return '"models" must list each model with its rates.'
  const listed: Record<string, Price> = {}
  for (const [model, price] of Object.entries(models)) {
    if (!isPrice(price)) return `${model} needs an input and an output rate, each a number of dollars, 0 or more.`
    if (price.input > unlisted.input || price.output > unlisted.output) return `${model} costs more than "unlisted", which must be the dearest rate.`
    listed[model] = price
  }
  return { updated, models: listed, unlisted }
}

const tokens = (count: unknown, worst: number) => (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : worst)
const costOf = (price: Price, input: number, output: number) => Math.ceil(input * price.input + output * price.output)

export function createSpend({ db, now, timeZone, prices = pricesFile }: { db: Db; now: () => number; timeZone: string; prices?: unknown }) {
  const table = checkedPrices(prices)
  const problem = typeof table === 'string' ? `The price table could not be used, so no cloud model is asked: ${table}` : null
  const dayOf = (at: number) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
  const capOf = async (read: Pick<Db, 'selectFrom'>) => Number((await read.selectFrom('meta').select('value').where('key', '=', CAP_KEY).executeTakeFirst())?.value ?? DEFAULT_CAP_MICROS)
  const dearest = async (): Promise<string[]> => JSON.parse((await db.selectFrom('meta').select('value').where('key', '=', DEAREST_KEY).executeTakeFirst())?.value ?? '[]')
  /** What a month has cost, per job: every call counted, and every call held and not yet counted at its worst case. `before`: only days before it. */
  const usedIn = async (read: Pick<Db, 'selectFrom'>, month: string, before?: string) => {
    let counted = read.selectFrom('model_usage').select(['job', 'cost_micros as micros']).where('month', '=', month)
    let held = read.selectFrom('model_hold').select(['job', 'worst_micros as micros']).where('month', '=', month)
    if (before) {
      counted = counted.where('day', '<', before)
      held = held.where('day', '<', before)
    }
    const byJob: Record<string, number> = {}
    for (const { job, micros } of [...(await counted.execute()), ...(await held.execute())]) byJob[job] = (byJob[job] ?? 0) + micros
    return { total: Object.values(byJob).reduce((sum, micros) => sum + micros, 0), byJob }
  }

  /** A model's rates: the table's, its provider's own (a made-up model in tests), or the dearest once a Full Member said so. */
  const priceOf = async (model: string, own?: Price): Promise<Price | undefined> => {
    if (typeof table === 'string') return undefined
    return table.models[model] ?? own ?? ((await dearest()).includes(model) ? table.unlisted : undefined)
  }

  return {
    /**
     * Before a cloud call is sent: admits it if its worst case (`input` and `output` tokens at the model's price) fits under
     * this month's cap with everything counted and held, and holds that worst case, in one transaction. Then `settle` it
     * once with how it ended; settling gives what it was counted at. A refusal says why the call must not be sent.
     */
    async hold(job: string, model: string, input: number, output: number, own?: Price): Promise<{ worst: number; settle(outcome: Outcome): Promise<number> } | { refused: Refusal }> {
      if (problem) return { refused: 'prices' }
      const price = await priceOf(model, own)
      if (!price) return { refused: 'unpriced' }
      const worst = costOf(price, input, output)
      const day = dayOf(now())
      const month = day.slice(0, 7)
      const id = newId()
      const admitted = await db.transaction().execute(async (trx) => {
        if ((await usedIn(trx, month)).total + worst > (await capOf(trx))) return false
        await trx.insertInto('model_hold').values({ id, job, model, day, month, worst_micros: worst, held_at: now() }).execute()
        return true
      })
      if (!admitted) return { refused: 'cap' }
      return {
        worst,
        settle: async (outcome) => {
          const [inputTokens, outputTokens] = typeof outcome === 'object' ? [tokens(outcome.inputTokens, input), tokens(outcome.outputTokens, output)] : outcome === 'unbilled' ? [0, 0] : [input, output]
          const cost = outcome === 'unbilled' ? 0 : outcome === 'unknown' ? worst : costOf(price, inputTokens, outputTokens)
          const row = { calls: 1, input_tokens: inputTokens, output_tokens: outputTokens, cost_micros: cost }
          // The hold goes only with the count that replaces it: if this write fails, the call stays counted at its worst.
          await db.transaction().execute(async (trx) => {
            await trx.deleteFrom('model_hold').where('id', '=', id).execute()
            await trx
              .insertInto('model_usage')
              .values({ id: `${job} ${day}`, job, day, month, ...row })
              .onConflict((oc) =>
                oc.column('id').doUpdateSet((eb) => ({
                  calls: eb('model_usage.calls', '+', 1),
                  input_tokens: eb('model_usage.input_tokens', '+', row.input_tokens),
                  output_tokens: eb('model_usage.output_tokens', '+', row.output_tokens),
                  cost_micros: eb('model_usage.cost_micros', '+', row.cost_micros),
                })),
              )
              .execute()
          })
          return cost
        },
      }
    },
    /**
     * This month's spend: exact (`spentMicros`, `byJob`, `reached`) for the cap and the server's own use, never sent to a
     * Member as it is; `shown` is what a Full Member sees, in whole dollars as of the end of yesterday in the Almirah's time
     * zone, so no one's questions today can be told from it (review finding 10).
     */
    async spend() {
      const today = dayOf(now())
      const month = today.slice(0, 7)
      const used = await usedIn(db, month)
      const before = await usedIn(db, month, today)
      const capMicros = await capOf(db)
      const dollars = (micros: number) => Math.round(micros / 1_000_000)
      return {
        month,
        capMicros,
        spentMicros: used.total,
        byJob: used.byJob,
        reached: used.total >= capMicros,
        shown: {
          asOf: today.endsWith('-01') ? null : dayOf(Date.parse(`${today}T12:00:00Z`) - 24 * 60 * 60_000),
          totalDollars: dollars(before.total),
          byJob: Object.fromEntries(Object.entries(before.byJob).map(([job, micros]) => [job, dollars(micros)])),
          nearCap: before.total >= capMicros * 0.8,
        },
        pricesUpdated: typeof table === 'string' ? null : table.updated,
        problem,
        unlisted: typeof table === 'string' ? null : table.unlisted,
        listed: typeof table === 'string' ? [] : Object.keys(table.models),
        dearest: await dearest(),
      }
    },
    async setCap(micros: number) {
      await db.insertInto('meta').values({ key: CAP_KEY, value: String(micros) }).onConflict((oc) => oc.column('key').doUpdateSet({ value: String(micros) })).execute()
    },
    /** A Full Member has said to count `model`, which is not in the table, at the dearest rate (review finding 5). */
    async priceAtDearest(model: string) {
      const value = JSON.stringify([...new Set([...(await dearest()), model])])
      await db.insertInto('meta').values({ key: DEAREST_KEY, value }).onConflict((oc) => oc.column('key').doUpdateSet({ value })).execute()
    },
    /** Whether `model` has a price to be counted at. */
    priced: async (model: string, own?: Price) => (await priceOf(model, own)) !== undefined,
  }
}
export type Spend = ReturnType<typeof createSpend>
