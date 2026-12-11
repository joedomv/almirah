import type { Db } from '../db/open.ts'
import prices from './prices.json' with { type: 'json' }

// ASK-24: the monthly spend cap for cloud models. Each call is priced from the usage its provider reports, at the rates in
// `prices.json`; a call whose usage is not reported is priced at its worst case. Spend is kept per job and calendar month
// in the Almirah's time zone, in millionths of a US dollar, so it survives a restart.

/** The day the price table was last updated: the screen says spend is an estimate as of then. */
export const PRICES_UPDATED = prices.updated
/** The cap until a Full Member sets one: $10 a month (open question 1's proposal). */
export const DEFAULT_CAP_MICROS = 10_000_000
const CAP_KEY = 'spend-cap-micros'

/** Tokens one call used; a count the provider did not report is undefined. */
export interface Usage {
  inputTokens?: number
  outputTokens?: number
}

/** A dollar per million tokens is a millionth of a dollar per token, so a price is already micros per token. */
const priceOf = (model: string) => (prices.models as Record<string, { input: number; output: number } | undefined>)[model] ?? prices.unlisted
const costOf = (model: string, input: number, output: number) => Math.ceil(input * priceOf(model).input + output * priceOf(model).output)

export function createSpend({ db, now, timeZone }: { db: Db; now: () => number; timeZone: string }) {
  // What calls in flight may cost at most: counted against the cap until each is settled, so calls sent together cannot
  // pass it. shortcut: one process only; a second server on the same database would not see these.
  let held = 0
  const month = () => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).format(now())
  const cap = async () => Number((await db.selectFrom('meta').select('value').where('key', '=', CAP_KEY).executeTakeFirst())?.value ?? DEFAULT_CAP_MICROS)
  const spentIn = async (m: string) => (await db.selectFrom('model_usage').select('cost_micros').where('month', '=', m).execute()).reduce((sum, row) => sum + row.cost_micros, 0)

  return {
    /**
     * Before a cloud call is sent: holds its worst case (`input` and `output` tokens at the model's price) against this
     * month's cap. Undefined when it would pass the cap: the call must not be sent. Otherwise `settle` it once it is over,
     * with the usage reported (a count missing is taken at its worst case), or 'not sent' when it never reached the provider.
     * Settling gives what the call was counted at.
     */
    async hold(model: string, input: number, output: number) {
      const worst = costOf(model, input, output)
      const m = month()
      const [limit, spent] = await Promise.all([cap(), spentIn(m)])
      // No await between this check and the hold: two calls cannot both take the last of the cap.
      if (spent + held + worst > limit) return undefined
      held += worst
      return async (job: string, usage: Usage | 'not sent') => {
        try {
          if (usage === 'not sent') return 0
          const [inputTokens, outputTokens] = [usage.inputTokens ?? input, usage.outputTokens ?? output]
          const row = { calls: 1, input_tokens: inputTokens, output_tokens: outputTokens, cost_micros: costOf(model, inputTokens, outputTokens) }
          await db
            .insertInto('model_usage')
            .values({ id: `${job} ${m}`, job, month: m, ...row })
            .onConflict((oc) =>
              oc.column('id').doUpdateSet((eb) => ({
                calls: eb('model_usage.calls', '+', 1),
                input_tokens: eb('model_usage.input_tokens', '+', row.input_tokens),
                output_tokens: eb('model_usage.output_tokens', '+', row.output_tokens),
                cost_micros: eb('model_usage.cost_micros', '+', row.cost_micros),
              })),
            )
            .execute()
          return row.cost_micros
        } finally {
          held -= worst
        }
      }
    },
    /** This month's spend against the cap, in total and per job. */
    async spend() {
      const m = month()
      const rows = await db.selectFrom('model_usage').select(['job', 'cost_micros']).where('month', '=', m).execute()
      return { month: m, capMicros: await cap(), spentMicros: rows.reduce((sum, row) => sum + row.cost_micros, 0), byJob: Object.fromEntries(rows.map((row) => [row.job, row.cost_micros])), pricesUpdated: PRICES_UPDATED }
    },
    async setCap(micros: number) {
      await db.insertInto('meta').values({ key: CAP_KEY, value: String(micros) }).onConflict((oc) => oc.column('key').doUpdateSet({ value: String(micros) })).execute()
    },
  }
}
export type Spend = ReturnType<typeof createSpend>
