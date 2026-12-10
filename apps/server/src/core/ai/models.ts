import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { generateText, type LanguageModel } from 'ai'
import type { Db } from '../db/open.ts'
import { SafeError } from '../safe-error.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'
import { localOnly, pinned, type Fetch, type Lookup } from './transport.ts'

/** The AI jobs (ASK-20). Ask joins this list when it is built. */
export type Job = 'parse-fallback' | 'categorise' | 'discovery'

/** ASK-25: Haiku 5.5 for every job but Ask. */
const DEFAULTS: Record<Job, string> = { 'parse-fallback': 'anthropic:claude-haiku-5-5', categorise: 'anthropic:claude-haiku-5-5', discovery: 'anthropic:claude-haiku-5-5' }

/** A job's model setting (ASK-20 to ASK-22). `fallback` is a `provider:model` tried when the first fails; null means falling back is off. */
export interface ModelSetting {
  model: string
  localOnly: boolean
  fallback: string | null
}

/** A provider (ASK-20): whether it runs on the family's own machines, and how to reach it now (undefined: not set up, such as no key). */
export interface Provider {
  local: boolean
  make(): Promise<{ languageModel(id: string): LanguageModel } | undefined>
}

/** The most a reply may be, in tokens, and how long one request may take (review findings 9 and 10). */
export const MAX_OUTPUT_TOKENS = 1000
export const REQUEST_MS = 30_000

/** No model the job may use answered. Its work waits for the next run (CAP-25, ASK-21). */
export class Unavailable extends SafeError {}

export interface ModelsOptions {
  db: Db
  secrets: Secrets
  /** How providers are reached, under the guards in `transport.ts`: tests pass a recording one. */
  fetch?: Fetch
  /** How a local model's host name is resolved, to check it is local. Tests pass made-up answers. */
  lookup?: Lookup
  /** Ollama's OpenAI-compatible address, from OLLAMA_URL. */
  ollamaUrl?: string
  /** More providers by name, such as a fake model in tests. */
  providers?: Record<string, Provider>
}

/**
 * A model per job (ADR 0006, ASK-20 to ASK-22). Anthropic and OpenAI are cloud providers, reached with the Almirah's keys
 * (`anthropic-api-key`, `openai-api-key`, ADR 0007); Ollama is local. A local-only job never calls a cloud provider, and a
 * job falls back to its second model only when one is set.
 * shortcut: no other OpenAI-compatible service yet (it needs an address and key setting); add it with #62's settings screen.
 */
export function createModels({ db, secrets, fetch = globalThis.fetch, lookup, ollamaUrl = 'http://localhost:11434/v1', providers: extra = {} }: ModelsOptions) {
  /**
   * A cloud provider, made with its key only once a Full Member has set one, pinned to its own API origin: the address is
   * given here, so an environment override (ANTHROPIC_BASE_URL, OPENAI_BASE_URL) is never used, and the key goes nowhere else.
   */
  const cloud = (secret: string, origin: string, create: (options: { apiKey: string; baseURL: string; fetch: Fetch }) => { languageModel(id: string): LanguageModel }): Provider => ({
    local: false,
    make: async () => {
      const apiKey = await secrets.get(secret, ALMIRAH)
      return apiKey ? create({ apiKey, baseURL: `${origin}/v1`, fetch: pinned(origin, fetch) }) : undefined
    },
  })
  const providers: Record<string, Provider> = {
    anthropic: cloud('anthropic-api-key', 'https://api.anthropic.com', createAnthropic),
    openai: cloud('openai-api-key', 'https://api.openai.com', createOpenAI),
    // Local by where its requests go, whatever OLLAMA_URL says (ASK-21).
    ollama: { local: true, make: async () => createOpenAICompatible({ name: 'ollama', baseURL: ollamaUrl, fetch: localOnly(fetch, lookup) }) },
    ...extra,
  }

  const settingOf = async (job: Job): Promise<ModelSetting> => {
    const row = await db.selectFrom('ai_job').selectAll().where('id', '=', job).executeTakeFirst()
    return row ? { model: row.model, localOnly: row.local_only === 1, fallback: row.fallback } : { model: DEFAULTS[job], localOnly: false, fallback: null }
  }

  return {
    settingOf,
    /** Whether every model the job may call runs on the family's own machines (ASK-21): local-only, or each provider local. */
    async local(job: Job) {
      const { model, localOnly, fallback } = await settingOf(job)
      return localOnly || [model, ...(fallback ? [fallback] : [])].every((name) => providers[name.split(':')[0] ?? '']?.local === true)
    },
    /** Sets a job's model. shortcut: no route yet; #62 adds Manage's settings, with the eval each change runs first (ASK-23). */
    async set(job: Job, setting: ModelSetting) {
      const row = { model: setting.model, local_only: setting.localOnly ? 1 : 0, fallback: setting.fallback }
      await db.insertInto('ai_job').values({ id: job, ...row }).onConflict((oc) => oc.column('id').doUpdateSet(row)).execute()
    },
    /**
     * One answer from the job's model, else its fallback; `model` is the `provider:model` that gave it, and `complete` false
     * when the reply was cut off (treat it as no answer). Each request, the fallback's too, takes one call from `budget`
     * when given (review finding 10). Throws `Unavailable` when none may answer, or the budget is spent.
     */
    async ask(job: Job, { system, prompt }: { system: string; prompt: string }, budget?: { calls: number }): Promise<{ text: string; model: string; complete: boolean }> {
      const { model, localOnly, fallback } = await settingOf(job)
      for (const name of fallback ? [model, fallback] : [model]) {
        const [providerName = '', ...id] = name.split(':')
        const provider = providers[providerName]
        // ASK-21: the guarantee is here, at the call, whatever the setting says.
        if (!provider || (localOnly && !provider.local)) continue
        const made = await provider.make()
        if (!made) continue
        if (budget && budget.calls-- <= 0) throw new Unavailable(`The ${job} job has made all the model calls one run may.`)
        try {
          // OpenAI keeps a response for later unless told not to (review finding 3).
          const { text, finishReason } = await generateText({
            model: made.languageModel(id.join(':')),
            system,
            prompt,
            maxRetries: 0,
            maxOutputTokens: MAX_OUTPUT_TOKENS,
            abortSignal: AbortSignal.timeout(REQUEST_MS),
            providerOptions: { openai: { store: false } },
          })
          return { text, model: name, complete: finishReason === 'stop' }
        } catch {
          // Down, refused or over its limits: the next model, if any.
        }
      }
      throw new Unavailable(`No model for the ${job} job answered.`)
    },
  }
}
export type Models = ReturnType<typeof createModels>
