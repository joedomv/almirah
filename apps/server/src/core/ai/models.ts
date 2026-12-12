import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { APICallError, generateText, jsonSchema, type LanguageModel, type ModelMessage, type ToolSet, type JSONSchema7 } from 'ai'
import type { Db } from '../db/open.ts'
import { SafeError } from '../safe-error.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'
import { createSpend, type Outcome, type Price, type Refusal, type Spend } from './spend.ts'
import { localOnly, pinned, Unbilled, type Fetch, type Lookup } from './transport.ts'

/** The AI jobs (ASK-20). */
export type Job = 'parse-fallback' | 'categorise' | 'discovery' | 'ask'

/** ASK-25: Sonnet 5.5 for Ask, Haiku 5.5 for every other job. */
const DEFAULTS: Record<Job, string> = { 'parse-fallback': 'anthropic:claude-haiku-5-5', categorise: 'anthropic:claude-haiku-5-5', discovery: 'anthropic:claude-haiku-5-5', ask: 'anthropic:claude-sonnet-5-5' }
/** Every job, each with a row on Manage → AI models. */
export const JOBS = Object.keys(DEFAULTS).filter((job): job is Job => job in DEFAULTS)
/** Jobs that read personal mail and so call a model only when every model they may call is local (#46). */
export const LOCAL_OR_NOTHING: readonly Job[] = ['discovery']

/** A tool a model may be offered (ASK-5): its name, what it does, and its input's JSON Schema. */
export interface ToolDefinition {
  name: string
  description: string
  inputSchema: JSONSchema7
}

/** One tool call a model asked for. `input` is whatever it sent: untrusted (ASK-8). */
export interface ToolCall {
  id: string
  name: string
  input: unknown
}

/** A job's model setting (ASK-20 to ASK-22). `fallback` is a `provider:model` tried when the first fails; null means falling back is off. */
export interface ModelSetting {
  model: string
  localOnly: boolean
  fallback: string | null
}

/** A provider (ASK-20): whether it runs on the family's own machines, and how to reach it now (undefined: not set up, such as no key). */
export interface Provider {
  local: boolean
  /** The Almirah's secret holding its key, for a provider that needs one. */
  secret?: string
  /** Its own rates, for a made-up provider defined in code; a real one is priced by `prices.json` (ASK-24). */
  price?: Price
  make(): Promise<{ languageModel(id: string): LanguageModel } | undefined>
}

/** The most a reply may be, in tokens, and how long one request may take (review findings 9 and 10). */
export const MAX_OUTPUT_TOKENS = 1000
export const REQUEST_MS = 30_000

/**
 * How a request may be made. `budget`: each attempt, a fallback's too, takes one call. `local`: only a local provider may
 * be tried, checked at each attempt (ASK-16). `signal`: aborts a request in flight, such as at a whole question's deadline.
 * `before`: runs before each attempt, and may throw to stop it.
 */
export interface Attempts {
  budget?: { calls: number }
  local?: boolean
  signal?: AbortSignal
  before?: () => Promise<void>
}

/** No model the job may use answered. Its work waits for the next run (CAP-25, ASK-21). */
export class Unavailable extends SafeError {}

/**
 * A cloud model may not be asked, though a local one still may (ASK-24): the month's cap is reached, the price table cannot
 * be used, the model has no price, or a Model trial has used its allowance. Typed, so Ask and a trial can tell it from a
 * model that did not answer (review finding 11).
 */
export class OverCap extends Unavailable {
  readonly reason: Refusal
  constructor(reason: Refusal, message: string) {
    super(message)
    this.reason = reason
  }
}

/** Why each refusal stops a job's cloud calls, in words. */
const REFUSED: Record<Refusal, string> = {
  cap: "This month's spending cap for cloud models is reached",
  prices: 'The price table cannot be used',
  unpriced: 'The model is not in the price table, and no Full Member has said to count it at the dearest rate',
  allowance: "The Model trial has spent its allowance",
}

const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'])
/**
 * Whether a failed call surely cost nothing (review finding 4): refused by our own transport before it went, never
 * connected, or answered with an error status by the provider. Anything else (a reply that could not be read, cut off,
 * too long) may have been billed, and is counted at its worst case.
 */
function unbilled(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 8; e = e instanceof Error ? e.cause : undefined, depth++) {
    if (e instanceof Unbilled) return true
    if (APICallError.isInstance(e) && e.statusCode !== undefined && e.statusCode >= 300) return true
    if (typeof e === 'object' && 'code' in e && typeof e.code === 'string' && NOT_CONNECTED.has(e.code)) return true
  }
  return false
}

/**
 * A call's worst case when its provider does not report what it used (ASK-24): every byte of the request a token, plus
 * this many for the provider's own wrapping, and the longest reply a call may have.
 */
export const WRAPPING_TOKENS = 1000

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
  /** Whether a job must be treated as local-only besides its own setting: a Model trial's server follows the Almirah's real one. */
  alsoLocalOnly?: (job: Job) => Promise<boolean>
  /** Told the name of each model that answered: a Model trial learns whether its model was reached (review finding 8). */
  answered?: (model: string) => void
  /** The price table, `prices.json` unless given (tests). */
  prices?: unknown
  /** The Almirah's clock and time zone: spend is counted per calendar month there (ASK-24). */
  now?: () => number
  timeZone?: string
  /** Where cloud calls are counted and capped; this server's own unless given, as the eval's throwaway server is (ASK-24). */
  spend?: Spend
}

/**
 * A model per job (ADR 0006, ASK-20 to ASK-22). Anthropic and OpenAI are cloud providers, reached with the Almirah's keys
 * (`anthropic-api-key`, `openai-api-key`, ADR 0007); Ollama is local. A local-only job never calls a cloud provider, and a
 * job falls back to its second model only when one is set.
 * shortcut: no other OpenAI-compatible service yet (it needs an address and a key setting); add both to Manage → AI models when one is asked for.
 */
export function createModels({ db, secrets, fetch = globalThis.fetch, lookup, ollamaUrl = 'http://localhost:11434/v1', providers: extra = {}, alsoLocalOnly, answered, now = Date.now, timeZone = 'Asia/Kolkata' /* ALMIRAH_TIME_ZONE: core.ts imports this module */, prices, spend = createSpend({ db, now, timeZone, prices }) }: ModelsOptions) {
  /**
   * A cloud provider, made with its key only once a Full Member has set one, pinned to its own API origin: the address is
   * given here, so an environment override (ANTHROPIC_BASE_URL, OPENAI_BASE_URL) is never used, and the key goes nowhere else.
   */
  const cloud = (secret: string, origin: string, create: (options: { apiKey: string; baseURL: string; fetch: Fetch }) => { languageModel(id: string): LanguageModel }): Provider => ({
    local: false,
    secret,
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

  /** The provider a `provider:model` names, and the model id; undefined for a name no provider of this server's own has (review finding 12). */
  const parsed = (name: string) => {
    const [providerName = '', ...id] = name.split(':')
    const provider = Object.hasOwn(providers, providerName) ? providers[providerName] : undefined
    return provider && id.length > 0 ? { provider, id: id.join(':') } : undefined
  }

  /**
   * The guard (ASK-16, ASK-21; review findings 1, 2, 6): whether a provider may be tried for the job now. Run before every
   * attempt, with the setting as it is at that instant: a cloud provider is refused when the prompt must stay local, the
   * job is local-only now, the job is Discovery (local or nothing), or `alsoLocalOnly` says so (a Model trial follows the
   * job's real setting).
   */
  const mayTry = async (job: Job, provider: Provider, setting: ModelSetting, local: boolean) =>
    provider.local || !(local || setting.localOnly || LOCAL_OR_NOTHING.includes(job) || (await alsoLocalOnly?.(job)))

  /**
   * The job's model, else its fallback; the first that answers, with the `provider:model` that gave it. The setting is read
   * again before each attempt, so a fallback read earlier is never tried without passing the guard as things stand then.
   * Each request sent, the fallback's too, takes one call from `budget` when given (review finding 10); an attempt refused
   * before it is sent takes none (review finding 11). Throws `Unavailable` when none may answer.
   */
  const generated = async (job: Job, call: { system: string; tools?: ToolSet } & ({ prompt: string } | { messages: ModelMessage[] }), { budget, local = false, signal, before }: Attempts = {}) => {
    let refused: OverCap | undefined
    for (const which of ['model', 'fallback'] as const) {
      const setting = await settingOf(job)
      const name = setting[which]
      if (!name) break
      const found = parsed(name)
      if (!found || !(await mayTry(job, found.provider, setting, local))) continue
      const made = await found.provider.make()
      if (!made) continue
      if (budget && budget.calls <= 0) throw new Unavailable(`The ${job} job has made all the model calls one run may.`)
      await before?.()
      // ASK-24: a cloud call is held against the cap before it is sent, and counted once it is over.
      const held = found.provider.local ? undefined : await spend.hold(job, name, Buffer.byteLength(JSON.stringify(call)) + WRAPPING_TOKENS, MAX_OUTPUT_TOKENS, found.provider.price)
      if (held && 'refused' in held) {
        refused = new OverCap(held.refused, `${REFUSED[held.refused]}, so the ${job} job asked no cloud model.`)
        continue
      }
      const settle = held?.settle
      // Final review, privacy 8: the setting may have changed during the awaits above; checked again just before it is sent.
      if (!found.provider.local) {
        const now = await settingOf(job)
        if (now[which] !== name || !(await mayTry(job, found.provider, now, local))) {
          await settle?.('unbilled')
          continue
        }
      }
      if (budget) budget.calls--
      let result
      try {
        // OpenAI keeps a response for later unless told not to (review finding 3).
        result = await generateText({
          ...call,
          model: made.languageModel(found.id),
          maxRetries: 0,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          abortSignal: signal ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]) : AbortSignal.timeout(REQUEST_MS),
          providerOptions: { openai: { store: false } },
        })
      } catch (e) {
        const outcome: Outcome = unbilled(e) ? 'unbilled' : 'unknown'
        await settle?.(outcome)
        // Down, refused or over its limits: the next model, if any.
        continue
      }
      await settle?.(result.usage)
      answered?.(name)
      return { result, model: name }
    }
    if (refused) throw refused
    throw new Unavailable(`No model for the ${job} job answered.`)
  }

  return {
    settingOf,
    /** The provider and model id a `provider:model` names, or undefined: the one parser for saving and sending (review finding 12). */
    parsed,
    /** The providers by name, as this server reaches them: the eval asks a model through these same ones (ASK-23). */
    providers,
    /** This month's spend against the cap (ASK-24). */
    spend: spend.spend,
    setCap: spend.setCap,
    priceAtDearest: spend.priceAtDearest,
    /** Where this server's cloud calls are counted: the eval's throwaway server counts through it too (ASK-23). */
    meter: spend,
    /** Whether every model the job may call runs on the family's own machines (ASK-21): local-only, or each provider local. */
    async local(job: Job) {
      const { model, localOnly, fallback } = await settingOf(job)
      return localOnly || [model, ...(fallback ? [fallback] : [])].every((name) => parsed(name)?.provider.local === true)
    },
    /** Whether the job's model or its fallback runs on the family's own machines: what a question holding a secret needs (ASK-16). */
    async hasLocal(job: Job) {
      const { model, fallback } = await settingOf(job)
      return [model, ...(fallback ? [fallback] : [])].some((name) => parsed(name)?.provider.local === true)
    },
    /** Sets a job's model (Manage → AI models, after a Model trial for Ask). Within `trx` when given (review finding 13). */
    async set(job: Job, setting: ModelSetting, trx: Pick<Db, 'insertInto'> = db) {
      const row = { model: setting.model, local_only: setting.localOnly ? 1 : 0, fallback: setting.fallback }
      await trx.insertInto('ai_job').values({ id: job, ...row }).onConflict((oc) => oc.column('id').doUpdateSet(row)).execute()
    },
    /**
     * One answer from the job's model, else its fallback (`generated`); `complete` is false when the reply was cut off
     * (treat it as no answer).
     */
    async ask(job: Job, { system, prompt }: { system: string; prompt: string }, { budget, local }: Pick<Attempts, 'budget' | 'local'> = {}): Promise<{ text: string; model: string; complete: boolean }> {
      const { result, model } = await generated(job, { system, prompt }, { budget, local })
      return { text: result.text, model, complete: result.finishReason === 'stop' }
    },
    /**
     * One step of a conversation with tools (ASK-3): the model answers in `text`, or asks for `toolCalls`, which the caller
     * runs itself and sends back after `reply` (the model's turn) in the next step's `messages`. No tool runs in here, and
     * the SDK does not check a call's input against its schema: the caller does (ASK-8).
     */
    async step(job: Job, { system, messages, tools }: { system: string; messages: ModelMessage[]; tools: readonly ToolDefinition[] }, attempts: Attempts = {}) {
      const toolSet: ToolSet = Object.fromEntries(tools.map((tool) => [tool.name, { description: tool.description, inputSchema: jsonSchema(tool.inputSchema) }]))
      const { result, model } = await generated(job, { system, messages, tools: toolSet }, attempts)
      return {
        text: result.text,
        toolCalls: result.toolCalls.map((call): ToolCall => ({ id: call.toolCallId, name: call.toolName, input: call.input })),
        reply: result.response.messages,
        model,
        complete: result.finishReason === 'stop' || result.finishReason === 'tool-calls',
      }
    },
  }
}
export type Models = ReturnType<typeof createModels>
