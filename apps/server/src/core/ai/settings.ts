import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Db } from '../db/open.ts'
import type { Jobs } from '../jobs/jobs.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'
import { JOBS, LOCAL_OR_NOTHING, type Job, type ModelSetting, type Models, type Provider } from './models.ts'
import type { Spend } from './spend.ts'

// Manage → AI models (ASK-20 to ASK-24): the Almirah's own settings, so only a Full Member sees or changes them. A model
// from a Member is untrusted: it names a provider this server knows and a model id, never an address (the only local
// address is OLLAMA_URL, the operator's). Keys are set through the secrets module and shown only as set or not.

/** A model id as providers write them (`claude-haiku-5-5`, `qwen3:8b`, `hf.co/made-up/model`): no spaces, nothing else. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/
export const LOCAL_ONLY_REFUSED = 'A local-only job may use only local models, as its model and its fallback.'
export const ONE_CHANGE = "Change whether Ask is local-only on its own first, then choose its model: a cloud model is never tried while Ask is local-only."

/** The most one Model trial may spend, and how long it may run: under the job runner's 10-minute health limit (review finding 9). */
export const TRIAL_LIMIT_MICROS = 2_000_000
export const TRIAL_MS = 8 * 60_000
/** A scored trial waits this long to be confirmed (review finding 7). */
export const TRIAL_KEPT_MS = 24 * 60 * 60_000

const isJob = (job: string): job is Job => JOBS.some((known) => known === job)

/** The jobs with an eval to run before a new model takes effect (ASK-23): Ask's is the only one so far. */
const EVALUATED: readonly Job[] = ['ask']

/** One model's part of a Model trial (review finding 8): its own score, whether it answered at all, and what it cost. */
export interface Tried {
  model: string
  answered: boolean
  passed: number
  total: number
  costMicros: number
  /** Why it was not scored; absent when it was. */
  failed?: string
}
/**
 * Runs Ask's eval against one model, with no fallback (`eval/model-eval.ts`, given by the app: the core does not import it,
 * review finding 13). `wanted()` false stops it before its next question, and it then says `stopped`.
 */
export type Evaluate = (options: { providers: Readonly<Record<string, Provider>>; spend: Spend; setting: ModelSetting; allowanceMicros: number; wanted: () => Promise<boolean>; alsoLocalOnly: (job: Job) => Promise<boolean> }) => Promise<Tried & { stopped?: boolean }>

const unavailable: Evaluate = async ({ setting }) => ({ model: setting.model, answered: false, passed: 0, total: 0, costMicros: 0, failed: 'This server cannot run the eval.' })

const settingJson = (setting: ModelSetting) => JSON.stringify({ model: setting.model, localOnly: setting.localOnly, fallback: setting.fallback })

export function settingsRoutes({ db, core, models, secrets, jobs, now, evaluate = unavailable }: { db: Db; core: Core; models: Models; secrets: Secrets; jobs: Jobs; now: () => number; evaluate?: Evaluate }) {
  const trialOf = (job: Job) => db.selectFrom('model_trial').selectAll().where('id', '=', job).executeTakeFirst()
  type Trial = NonNullable<Awaited<ReturnType<typeof trialOf>>>
  /** A trial is over when a day has passed, or the setting it was started against has changed (review finding 7). */
  const expired = async (job: Job, trial: Trial) => trial.started_at + TRIAL_KEPT_MS < now() || trial.against !== settingJson(await models.settingOf(job))
  /** The models a trial tries: each one it changes, alone (review finding 8). */
  const changed = (trial: Trial) => {
    const against: ModelSetting = JSON.parse(trial.against)
    return [...(trial.model !== against.model ? [trial.model] : []), ...(trial.fallback !== null && trial.fallback !== against.fallback ? [trial.fallback] : [])]
  }
  const fail = (job: Job, run: string, message: string) => db.updateTable('model_trial').set({ state: 'failed', message }).where('id', '=', job).where('run', '=', run).where('state', '=', 'running').execute()

  // ASK-23: the eval of a chosen model runs as a job, never inside a request. It writes only while its own try is still the
  // one waiting and unexpired, and checks that, its deadline and its allowance before every question.
  jobs.define<{ job: Job; run: string }>(
    'model-eval',
    async ({ job, run }) => {
      const waiting = async () => {
        const trial = await db.selectFrom('model_trial').selectAll().where('id', '=', job).where('run', '=', run).where('state', '=', 'running').executeTakeFirst()
        return trial && !(await expired(job, trial)) ? trial : undefined
      }
      const trial = await waiting()
      if (!trial) return
      // A second start means the first was cut off, by a stop or a crash: it is not run again, and spends no more (review finding 9).
      if (trial.attempted === 1) return void (await fail(job, run, 'The eval was cut off before it finished. Try again.'))
      await db.updateTable('model_trial').set({ attempted: 1 }).where('id', '=', job).where('run', '=', run).execute()
      const until = now() + TRIAL_MS
      const results: Tried[] = []
      let spent = 0
      for (const model of changed(trial)) {
        const setting = { model, localOnly: trial.local_only === 1, fallback: null }
        // Never thrown: the runner would try it again within minutes, and spend again.
        const tried = await evaluate({
          providers: models.providers,
          spend: models.meter,
          setting,
          allowanceMicros: trial.allowance_micros - spent,
          wanted: async () => now() < until && (await waiting()) !== undefined,
          // The trial obeys the job's real setting as it is at each attempt (review finding 6).
          alsoLocalOnly: async (j) => (await models.settingOf(j)).localOnly,
        }).catch((): Tried & { stopped?: boolean } => ({ model, answered: false, passed: 0, total: 0, costMicros: 0, failed: 'The eval could not run. Try again later.' }))
        spent += tried.costMicros
        if (tried.stopped && now() < until) return // Cancelled, replaced or expired: nothing is written.
        results.push(tried.stopped ? { ...tried, failed: 'The eval ran out of time before it finished.' } : tried)
        if (results.at(-1)?.failed) break
      }
      const failure = results.find((tried) => tried.failed)
      await db
        .updateTable('model_trial')
        .set({ state: failure ? 'failed' : 'scored', message: failure ? `${failure.model}: ${failure.failed}` : null, results: JSON.stringify(results), cost_micros: spent })
        .where('id', '=', job)
        .where('run', '=', run)
        .where('state', '=', 'running')
        .execute()
    },
    // The runner gave up on it: it is marked failed, never left running (review finding 9).
    async ({ job, run }) => void (await fail(job, run, 'The eval failed and was given up. Try again.')),
  )

  /** A body that is exactly a setting with known providers, or why not. */
  const settingFrom = (body: unknown): ModelSetting | string => {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'Send {"model", "localOnly", "fallback"}.'
    const fields: Record<string, unknown> = { ...body }
    const { model, localOnly, fallback, ...rest } = fields
    if (Object.keys(rest).length > 0) return `Unknown field: ${Object.keys(rest).join(', ')}.`
    // One parser for saving and for sending (review finding 12).
    const valid = (name: unknown): name is string => typeof name === 'string' && models.parsed(name) !== undefined && MODEL_ID.test(models.parsed(name)?.id ?? '')
    if (!valid(model) || (fallback !== null && !valid(fallback)) || typeof localOnly !== 'boolean') return 'A model is written provider:model, with a provider this Almirah knows; localOnly is true or false; fallback is another model or null.'
    if (localOnly && [model, fallback].some((name) => name !== null && !models.parsed(name)?.provider.local)) return LOCAL_ONLY_REFUSED
    return { model, localOnly, fallback }
  }
  /** A cloud model with no price may not be chosen until a Full Member says to count it at the dearest rate (review finding 5). */
  const unpriced = async (setting: ModelSetting) => {
    for (const name of [setting.model, setting.fallback]) {
      const provider = name === null ? undefined : models.parsed(name)?.provider
      if (name !== null && provider && !provider.local && !(await models.meter.priced(name, provider.price))) return `${name} is not in the price table. Count it at the dearest rate first, or choose another model.`
    }
    return undefined
  }
  /** The run a confirm or cancel names: the trial the Member was shown (review finding 7). */
  const byRun = validator('query', (query: Record<string, string | string[]>, c) => (typeof query.run === 'string' ? { run: query.run } : c.json({ error: 'Name the trial: ?run=…' }, 400)))

  return new Hono<SignedIn<object>>()
    .use(core.signedIn<object>('full'))
    .get('/models', async (c) => {
      const keys = await secrets.names(ALMIRAH)
      const rows = await Promise.all(
        JOBS.map(async (job) => {
          const trial = await trialOf(job)
          const stale = trial && trial.state !== 'failed' && (await expired(job, trial))
          const results: Tried[] = JSON.parse(trial?.results ?? '[]')
          return {
            job,
            ...(await models.settingOf(job)),
            localOrNothing: LOCAL_OR_NOTHING.includes(job),
            evaluated: EVALUATED.includes(job),
            trial: trial
              ? {
                  run: trial.run,
                  model: trial.model,
                  localOnly: trial.local_only === 1,
                  fallback: trial.fallback,
                  state: stale ? ('expired' as const) : trial.state,
                  results,
                  allowanceMicros: trial.allowance_micros,
                  costMicros: trial.cost_micros,
                  message: stale ? 'This trial is over: a day has passed, or the setting it was started against has changed. Try the model again.' : trial.message,
                }
              : null,
          }
        }),
      )
      const providers = Object.entries(models.providers).map(([name, provider]) => ({ name, local: provider.local, keySet: provider.secret ? keys.includes(provider.secret) : null }))
      const { listed, dearest, unlisted, problem } = await models.spend()
      return c.json({ jobs: rows, providers, prices: { listed, dearest, unlisted, problem }, trialLimitMicros: TRIAL_LIMIT_MICROS }, 200)
    })
    .put(
      '/models/:job',
      validator('json', (body: unknown, c) => {
        const setting = settingFrom(body)
        return typeof setting === 'string' ? c.json({ error: setting }, 400) : setting
      }),
      async (c) => {
        const job = c.req.param('job')
        if (!isJob(job)) return c.json({ error: 'No such job.' }, 404)
        const setting = c.req.valid('json')
        const refused = await unpriced(setting)
        if (refused) return c.json({ error: refused }, 400)
        const current = await models.settingOf(job)
        const newModel = setting.model !== current.model || (setting.fallback !== current.fallback && setting.fallback !== null)
        // A new model for a job with an eval waits on it (ASK-23); switching local-only alone chooses no new model.
        if (EVALUATED.includes(job) && newModel) {
          // Trying a cloud model for a local-only job needs local-only turned off first, as its own change (review finding 6).
          if (setting.localOnly !== current.localOnly) return c.json({ error: ONE_CHANGE }, 400)
          const { capMicros, spentMicros } = await models.spend()
          // Its own allowance, asked for before it starts: what is left under the cap, and no more than the stated limit.
          const allowance = Math.max(0, Math.min(capMicros - spentMicros, TRIAL_LIMIT_MICROS))
          const run = newId()
          const row = { run, model: setting.model, local_only: setting.localOnly ? 1 : 0, fallback: setting.fallback, against: settingJson(current), state: 'running', results: '[]', allowance_micros: allowance, cost_micros: 0, attempted: 0, message: null, started_at: now() }
          await db.transaction().execute(async (trx) => {
            await trx.insertInto('model_trial').values({ id: job, ...row }).onConflict((oc) => oc.column('id').doUpdateSet(row)).execute()
            await jobs.enqueue('model-eval', { job, run }, trx)
          })
          return c.json({ run, allowanceMicros: allowance }, 202)
        }
        await models.set(job, setting)
        return c.json({ setting }, 200)
      },
    )
    // The Member confirms the scored trial they were shown, by its run: only then does it take effect (review finding 7).
    .post('/models/:job/trial', byRun, async (c) => {
      const job = c.req.param('job')
      if (!isJob(job)) return c.json({ error: 'No such job.' }, 404)
      const trial = await trialOf(job)
      if (!trial || trial.run !== c.req.valid('query').run || trial.state !== 'scored' || (await expired(job, trial))) return c.json({ error: 'That trial is no longer waiting to be confirmed. Look again.' }, 409)
      const setting = { model: trial.model, localOnly: trial.local_only === 1, fallback: trial.fallback }
      const taken = await db.transaction().execute(async (trx) => {
        const gone = await trx.deleteFrom('model_trial').where('id', '=', job).where('run', '=', trial.run).where('state', '=', 'scored').executeTakeFirst()
        if (gone.numDeletedRows !== 1n) return false
        await models.set(job, setting, trx)
        return true
      })
      return taken ? c.json({ setting }, 200) : c.json({ error: 'That trial is no longer waiting to be confirmed. Look again.' }, 409)
    })
    // Cancelled or dismissed, by its run: the old model stays, and a running eval stops before its next question.
    .delete('/models/:job/trial', byRun, async (c) => {
      const job = c.req.param('job')
      if (!isJob(job)) return c.json({ error: 'No such job.' }, 404)
      const gone = await db.deleteFrom('model_trial').where('id', '=', job).where('run', '=', c.req.valid('query').run).executeTakeFirst()
      return gone.numDeletedRows === 1n ? c.body(null, 204) : c.json({ error: 'That trial is no longer there. Look again.' }, 409)
    })
    // A Full Member says to count a model that is not in the price table at the dearest rate (review finding 5).
    .post(
      '/prices/dearest',
      validator('json', (body: unknown, c) => {
        const model = typeof body === 'object' && body !== null && 'model' in body ? body.model : undefined
        const found = typeof model === 'string' ? models.parsed(model) : undefined
        return typeof model === 'string' && found && !found.provider.local && MODEL_ID.test(found.id) ? { model } : c.json({ error: 'Send {"model"}: a cloud model, written provider:model.' }, 400)
      }),
      async (c) => {
        await models.priceAtDearest(c.req.valid('json').model)
        return c.body(null, 204)
      },
    )
    // ASK-24: this month's spend, as a Full Member may see it: whole dollars, as of the end of yesterday (review finding 10).
    .get('/usage', async (c) => {
      const { month, capMicros, reached, shown, pricesUpdated, problem } = await models.spend()
      return c.json({ month, capMicros, reached, ...shown, pricesUpdated, problem }, 200)
    })
    .put(
      '/usage',
      validator('json', (body: unknown, c) => {
        const capUsd = typeof body === 'object' && body !== null && 'capUsd' in body ? body.capUsd : undefined
        return typeof capUsd === 'number' && Number.isFinite(capUsd) && capUsd >= 0 && capUsd <= 100_000 ? { capUsd } : c.json({ error: 'Send {"capUsd"}: US dollars a month, from 0 to 100,000.' }, 400)
      }),
      async (c) => {
        await models.setCap(Math.round(c.req.valid('json').capUsd * 1_000_000))
        return c.body(null, 204)
      },
    )
}
