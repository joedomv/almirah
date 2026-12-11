import { Hono } from 'hono'
import type { Core, SignedIn } from '../core.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'
import { JOBS, LOCAL_OR_NOTHING, type Job, type ModelSetting, type Models } from './models.ts'

// Manage → AI models (ASK-20 to ASK-24): the Almirah's own settings, so only a Full Member sees or changes them. A model
// from a Member is untrusted: it names a provider this server knows and a model id, never an address (the only local
// address is OLLAMA_URL, the operator's). Keys are set through the secrets module and shown only as set or not.

/** A model id as providers write them (`claude-haiku-5-5`, `qwen3:8b`, `hf.co/made-up/model`): no spaces, nothing else. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/
export const LOCAL_ONLY_REFUSED = 'A local-only job may use only local models, as its model and its fallback.'

const isJob = (job: string): job is Job => JOBS.some((known) => known === job)

export function settingsRoutes({ core, models, secrets }: { core: Core; models: Models; secrets: Secrets }) {
  const providerOf = (name: string) => models.providers[name.split(':')[0] ?? '']

  /** A body that is exactly a setting with known providers, or why not. */
  const settingFrom = (body: unknown): ModelSetting | string => {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) return 'Send {"model", "localOnly", "fallback"}.'
    const { model, localOnly, fallback, ...rest } = { ...body }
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
      const jobs = await Promise.all(
        JOBS.map(async (job) => ({ job, ...(await models.settingOf(job)), localOrNothing: LOCAL_OR_NOTHING.includes(job), evaluated: job === 'ask', trial: null })),
      )
      const providers = Object.entries(models.providers).map(([name, provider]) => ({ name, local: provider.local, keySet: provider.secret ? keys.includes(provider.secret) : null }))
      return c.json({ jobs, providers }, 200)
    })
    .put('/models/:job', async (c) => {
      const job = c.req.param('job')
      if (!isJob(job)) return c.json({ error: 'No such job.' }, 404)
      const setting = settingFrom(await c.req.json().catch(() => undefined))
      if (typeof setting === 'string') return c.json({ error: setting }, 400)
      await models.set(job, setting)
      return c.json({ setting }, 200)
    })
    // ASK-24: this month's spend, per job and in total, against the cap.
    .get('/usage', async (c) => c.json(await models.spend(), 200))
    .put('/usage', async (c) => {
      const body: unknown = await c.req.json().catch(() => undefined)
      const capUsd = typeof body === 'object' && body !== null && 'capUsd' in body ? body.capUsd : undefined
      if (typeof capUsd !== 'number' || !Number.isFinite(capUsd) || capUsd < 0 || capUsd > 100_000) return c.json({ error: 'Send {"capUsd"}: US dollars a month, from 0 to 100,000.' }, 400)
      await models.setCap(Math.round(capUsd * 1_000_000))
      return c.json(await models.spend(), 200)
    })
}
