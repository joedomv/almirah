import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { evalModel } from '../../eval/model-eval.ts'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Db } from '../db/open.ts'
import type { Jobs } from '../jobs/jobs.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'
import { JOBS, LOCAL_OR_NOTHING, type Job, type ModelSetting, type Models } from './models.ts'

// Manage → AI models (ASK-20 to ASK-24): the Almirah's own settings, so only a Full Member sees or changes them. A model
// from a Member is untrusted: it names a provider this server knows and a model id, never an address (the only local
// address is OLLAMA_URL, the operator's). Keys are set through the secrets module and shown only as set or not.

/** A model id as providers write them (`claude-haiku-5-5`, `qwen3:8b`, `hf.co/made-up/model`): no spaces, nothing else. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/
export const LOCAL_ONLY_REFUSED = 'A local-only job may use only local models, as its model and its fallback.'

const isJob = (job: string): job is Job => JOBS.some((known) => known === job)

/** The jobs with an eval to run before a new model takes effect (ASK-23): Ask's is the only one so far. */
const EVALUATED: readonly Job[] = ['ask']

export function settingsRoutes({ db, core, models, secrets, jobs, now }: { db: Db; core: Core; models: Models; secrets: Secrets; jobs: Jobs; now: () => number }) {
  const providerOf = (name: string) => models.providers[name.split(':')[0] ?? '']
  const trialOf = (job: Job) => db.selectFrom('model_trial').selectAll().where('id', '=', job).executeTakeFirst()

  // ASK-23: the eval of a chosen model runs as a job, never inside a request. It writes its score only while its own try
  // is still the one waiting: a cancelled or replaced trial is gone, and an eval checks before every question.
  jobs.define<{ job: Job; run: string }>('model-eval', async ({ job, run }) => {
    const waiting = () => db.selectFrom('model_trial').selectAll().where('id', '=', job).where('run', '=', run).where('state', '=', 'running').executeTakeFirst()
    const trial = await waiting()
    if (!trial) return
    const setting = { model: trial.model, localOnly: trial.local_only === 1, fallback: trial.fallback }
    // Never thrown: the runner would try it again within minutes, and spend again.
    const scored = await evalModel({ providers: models.providers, spend: models.meter, setting, wanted: async () => (await waiting()) !== undefined }).catch(() => ({ failed: 'The eval could not run. Try again later.', costMicros: 0 }))
    if ('cancelled' in scored) return
    const result = 'failed' in scored ? { state: 'failed', message: scored.failed } : { state: 'scored', passed: scored.passed, total: scored.total }
    await db.updateTable('model_trial').set({ ...result, cost_micros: scored.costMicros }).where('id', '=', job).where('run', '=', run).where('state', '=', 'running').execute()
  })

  /** A body that is exactly a setting with known providers, or why not. */
  const settingFrom = (body: unknown): ModelSetting | string => {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'Send {"model", "localOnly", "fallback"}.'
    const fields: Record<string, unknown> = { ...body }
    const { model, localOnly, fallback, ...rest } = fields
    if (Object.keys(rest).length > 0) return `Unknown field: ${Object.keys(rest).join(', ')}.`
    const valid = (name: unknown): name is string => {
      if (typeof name !== 'string') return false
      const [provider = '', ...id] = name.split(':')
      return models.providers[provider] !== undefined && MODEL_ID.test(id.join(':'))
    }
    if (!valid(model) || (fallback !== null && !valid(fallback)) || typeof localOnly !== 'boolean') return 'A model is written provider:model, with a provider this Almirah knows; localOnly is true or false; fallback is another model or null.'
    if (localOnly && [model, fallback].some((name) => name !== null && !providerOf(name)?.local)) return LOCAL_ONLY_REFUSED
    return { model, localOnly, fallback }
  }

  return new Hono<SignedIn<object>>()
    .use(core.signedIn<object>('full'))
    .get('/models', async (c) => {
      const keys = await secrets.names(ALMIRAH)
      const rows = await Promise.all(
        JOBS.map(async (job) => {
          const trial = await trialOf(job)
          return {
            job,
            ...(await models.settingOf(job)),
            localOrNothing: LOCAL_OR_NOTHING.includes(job),
            evaluated: EVALUATED.includes(job),
            trial: trial ? { model: trial.model, localOnly: trial.local_only === 1, fallback: trial.fallback, state: trial.state, passed: trial.passed, total: trial.total, costMicros: trial.cost_micros, message: trial.message } : null,
          }
        }),
      )
      const providers = Object.entries(models.providers).map(([name, provider]) => ({ name, local: provider.local, keySet: provider.secret ? keys.includes(provider.secret) : null }))
      return c.json({ jobs: rows, providers }, 200)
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
        const current = await models.settingOf(job)
        // A new model for a job with an eval waits on it (ASK-23); switching local-only alone chooses no new model.
        if (EVALUATED.includes(job) && (setting.model !== current.model || setting.fallback !== current.fallback)) {
          const run = newId()
          const row = { run, model: setting.model, local_only: setting.localOnly ? 1 : 0, fallback: setting.fallback, state: 'running', passed: null, total: null, cost_micros: 0, message: null, started_at: now() }
          await db.transaction().execute(async (trx) => {
            await trx.insertInto('model_trial').values({ id: job, ...row }).onConflict((oc) => oc.column('id').doUpdateSet(row)).execute()
            await jobs.enqueue('model-eval', { job, run }, trx)
          })
          return c.json({ trial: 'running' as const }, 202)
        }
        await models.set(job, setting)
        return c.json({ setting }, 200)
      },
    )
    // The Member confirms a scored model: only then does it take effect.
    .post('/models/:job/trial', async (c) => {
      const job = c.req.param('job')
      if (!isJob(job)) return c.json({ error: 'No such job.' }, 404)
      const trial = await trialOf(job)
      if (trial?.state !== 'scored') return c.json({ error: 'There is no scored model waiting to be confirmed.' }, 409)
      const setting = { model: trial.model, localOnly: trial.local_only === 1, fallback: trial.fallback }
      await db.transaction().execute(async (trx) => {
        const taken = await trx.deleteFrom('model_trial').where('id', '=', job).where('run', '=', trial.run).where('state', '=', 'scored').executeTakeFirst()
        if (taken.numDeletedRows === 1n) await trx.insertInto('ai_job').values({ id: job, model: setting.model, local_only: setting.localOnly ? 1 : 0, fallback: setting.fallback }).onConflict((oc) => oc.column('id').doUpdateSet({ model: setting.model, local_only: setting.localOnly ? 1 : 0, fallback: setting.fallback })).execute()
      })
      return c.json({ setting }, 200)
    })
    // Cancelled, running or not: the old model stays, and a running eval stops before its next question.
    .delete('/models/:job/trial', async (c) => {
      const job = c.req.param('job')
      if (!isJob(job)) return c.json({ error: 'No such job.' }, 404)
      await db.deleteFrom('model_trial').where('id', '=', job).execute()
      return c.body(null, 204)
    })
    // ASK-24: this month's spend, per job and in total, against the cap.
    .get('/usage', async (c) => c.json(await models.spend(), 200))
    .put(
      '/usage',
      validator('json', (body: unknown, c) => {
        const capUsd = typeof body === 'object' && body !== null && 'capUsd' in body ? body.capUsd : undefined
        return typeof capUsd === 'number' && Number.isFinite(capUsd) && capUsd >= 0 && capUsd <= 100_000 ? { capUsd } : c.json({ error: 'Send {"capUsd"}: US dollars a month, from 0 to 100,000.' }, 400)
      }),
      async (c) => {
        await models.setCap(Math.round(c.req.valid('json').capUsd * 1_000_000))
        return c.json(await models.spend(), 200)
      },
    )
}
