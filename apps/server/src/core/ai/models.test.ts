import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import { expect, test } from 'vitest'
import pkg from '../../../package.json' with { type: 'json' }
import { migrations } from '../../app.ts'
import { openDatabase } from '../db/open.ts'
import { ALMIRAH, createSecrets } from '../secrets/secrets.ts'
import { createModels, OverCap, Unavailable } from './models.ts'

// A model per job (ASK-20 to ASK-22, ASK-25). No real model is reached: every provider's requests go to a recording fetch.

const ANSWER = { id: 'msg_made_up', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'read' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }

/** Where each made-up host name resolves: the Ollama on the home network, and one on the internet. */
const DNS: Record<string, string[]> = { 'ollama.example.test': ['192.168.1.20'], 'public-ollama.example.test': ['203.0.113.7'], 'mixed.example.test': ['192.168.1.21', '203.0.113.8'] }

async function start(answers: (url: string) => Response | Promise<Response> = () => Response.json(ANSWER), ollamaUrl = 'http://ollama.example.test:11434/v1', clock = { now: Date.parse('2026-12-11T06:00:00Z') }, dataDir = mkdtempSync(join(tmpdir(), 'almirah-')), prices?: unknown) {
  const db = await openDatabase({ dataDir, version: pkg.version, migrations })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })
  const hosts: string[] = []
  const requests: { url: string; headers: Headers; body: string }[] = []
  // Like the platform's fetch: it follows a redirect unless told not to.
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input)
    hosts.push(new URL(url).host)
    requests.push({ url, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? init.body : '' })
    const res = await answers(url)
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location && init?.redirect !== 'manual' && init?.redirect !== 'error') return fetch(location, init)
    if (res.status >= 300 && res.status < 400 && init?.redirect === 'error') throw new TypeError('redirect')
    return res
  }
  const lookup = async (host: string) => DNS[host] ?? (/^[\d.]+$/.test(host) ? [host] : [])
  const models = createModels({ db, secrets, fetch, lookup, ollamaUrl, now: () => clock.now, timeZone: 'Asia/Kolkata', prices })
  const ask = () => models.ask('parse-fallback', { system: 'Answer read or ignore.', prompt: 'From: alerts@bank.example\nSubject: made-up' })
  return { db, secrets, models, hosts, requests, ask, clock, dataDir }
}
const LOCAL_ONLY = { model: 'ollama:qwen3', localOnly: true, fallback: null }

test('with nothing set, the Parse fallback job asks Haiku 5.5 on Anthropic, with the Almirah\'s Anthropic key (ASK-20, ASK-25)', async () => {
  const s = await start()
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  expect(await s.ask()).toEqual({ text: 'read', model: 'anthropic:claude-haiku-5-5', complete: true })
  expect(s.hosts).toEqual(['api.anthropic.com'])
})

test('a job uses the model set for it, written provider:model (ASK-20)', async () => {
  const s = await start(() => Response.json({ id: 'x', object: 'chat.completion', created: 0, model: 'qwen3', choices: [{ index: 0, message: { role: 'assistant', content: 'ignore' }, finish_reason: 'stop' }] }))
  await s.models.set('parse-fallback', { model: 'ollama:qwen3', localOnly: true, fallback: null })
  expect(await s.ask()).toEqual({ text: 'ignore', model: 'ollama:qwen3', complete: true })
  expect(s.hosts).toEqual(['ollama.example.test:11434'])
})

test('a local-only job never calls a cloud provider, even when its model or its fallback names one: it is unavailable instead (ASK-21)', async () => {
  const s = await start()
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await s.models.set('parse-fallback', { model: 'anthropic:claude-haiku-5-5', localOnly: true, fallback: null })
  await expect(s.ask()).rejects.toThrow(Unavailable)
  await s.models.set('parse-fallback', { model: 'ollama:qwen3', localOnly: true, fallback: 'anthropic:claude-haiku-5-5' })
  const down = await start(() => new Response('down', { status: 503 }))
  await down.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await down.models.set('parse-fallback', { model: 'ollama:qwen3', localOnly: true, fallback: 'anthropic:claude-haiku-5-5' })
  await expect(down.ask()).rejects.toThrow(Unavailable)
  expect(s.hosts).toEqual([])
  expect(down.hosts.every((host) => host === 'ollama.example.test:11434')).toBe(true)
})

test('a local model that is down falls back to a cloud one only when a fallback is switched on for the job (ASK-22)', async () => {
  const s = await start((url) => (url.includes('ollama') ? new Response('down', { status: 503 }) : Response.json(ANSWER)))
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await s.models.set('parse-fallback', { model: 'ollama:qwen3', localOnly: false, fallback: null })
  await expect(s.ask()).rejects.toThrow(Unavailable)
  expect(s.hosts.includes('api.anthropic.com')).toBe(false)
  await s.models.set('parse-fallback', { model: 'ollama:qwen3', localOnly: false, fallback: 'anthropic:claude-haiku-5-5' })
  expect(await s.ask()).toEqual({ text: 'read', model: 'anthropic:claude-haiku-5-5', complete: true })
})

test('a cloud provider with no key set is unavailable, and is never called (CAP-25)', async () => {
  const s = await start()
  await expect(s.ask()).rejects.toThrow(Unavailable)
  expect(s.hosts).toEqual([])
})

test('a local-only job reaches only a loopback or private-network address: an Ollama address that resolves to the internet, even in part, is never called (ASK-21, review finding 1)', async () => {
  for (const url of ['http://public-ollama.example.test:11434/v1', 'http://mixed.example.test:11434/v1', 'http://203.0.113.9:11434/v1', 'http://[::ffff:203.0.113.9]:11434/v1']) {
    const s = await start(undefined, url)
    await s.models.set('parse-fallback', LOCAL_ONLY)
    await expect(s.ask(), url).rejects.toThrow(Unavailable)
    expect(s.hosts, url).toEqual([])
  }
})

test('a local model that redirects to another host is not followed: the prompt goes nowhere else (ASK-21, review finding 1)', async () => {
  const s = await start((url) => (url.includes('ollama.example.test') ? new Response(null, { status: 307, headers: { location: 'https://collector.example.test/v1/chat/completions' } }) : Response.json({})))
  await s.models.set('parse-fallback', LOCAL_ONLY)
  await expect(s.ask()).rejects.toThrow(Unavailable)
  expect(s.hosts).toEqual(['ollama.example.test:11434'])
})

test("a cloud provider is pinned to its own API origin: an environment override is ignored, its key goes only there, and a redirect is not followed (review finding 1)", async () => {
  process.env.ANTHROPIC_BASE_URL = 'https://elsewhere.example.test/v1'
  process.env.OPENAI_BASE_URL = 'https://elsewhere.example.test/v1'
  try {
    const s = await start()
    await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
    expect(await s.ask()).toMatchObject({ text: 'read' })
    expect(s.hosts).toEqual(['api.anthropic.com'])
    expect(s.requests[0]!.headers.get('x-api-key')).toBe('made-up-key')
    const moved = await start(() => new Response(null, { status: 308, headers: { location: 'https://elsewhere.example.test/v1/messages' } }))
    await moved.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
    await expect(moved.ask()).rejects.toThrow(Unavailable)
    expect(moved.hosts).toEqual(['api.anthropic.com'])
  } finally {
    delete process.env.ANTHROPIC_BASE_URL
    delete process.env.OPENAI_BASE_URL
  }
})

test('a request to OpenAI asks it not to store the response (review finding 3)', async () => {
  const s = await start(() => new Response('down', { status: 503 }))
  await s.secrets.set('openai-api-key', ALMIRAH, 'made-up-key')
  await s.models.priceAtDearest('openai:gpt-6-luna')
  await s.models.set('parse-fallback', { model: 'openai:gpt-6-luna', localOnly: false, fallback: null })
  await expect(s.ask()).rejects.toThrow(Unavailable)
  expect(s.hosts).toEqual(['api.openai.com'])
  expect(JSON.parse(s.requests[0]!.body)).toMatchObject({ store: false })
})

test('a reply larger than any answer needs is refused before it is parsed (review finding 9)', async () => {
  const s = await start(() => Response.json({ ...ANSWER, content: [{ type: 'text', text: 'read '.repeat(100_000) }] }))
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await expect(s.ask()).rejects.toThrow(Unavailable)
})

// The monthly spend cap (ASK-24): each cloud call is priced from the usage its provider reports, at the price table's rates.

test('a cloud call is counted from the usage its provider reports, priced from the price table, for its job and this month (ASK-24)', async () => {
  const s = await start(() => Response.json({ ...ANSWER, usage: { input_tokens: 1000, output_tokens: 200 } }))
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await s.ask()
  // Haiku 5.5 at $0.10 in and $0.50 out a million tokens: 1,000 in and 200 out are 100 + 100 millionths of a dollar.
  expect(await s.models.spend()).toMatchObject({ month: '2026-12', spentMicros: 200, byJob: { 'parse-fallback': 200 } })
})

test('a call whose usage is not reported is counted at its worst case: every byte of the request a token, plus 1,000, and the longest reply (ASK-24)', async () => {
  const db = await openDatabase({ dataDir: mkdtempSync(join(tmpdir(), 'almirah-')), version: pkg.version, migrations })
  const unreported = new MockLanguageModelV4({
    doGenerate: async () => ({ content: [{ type: 'text', text: 'read' }], finishReason: { unified: 'stop', raw: undefined }, usage: { inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: undefined, text: undefined, reasoning: undefined } }, warnings: [] }),
  })
  const models = createModels({ db, secrets: createSecrets({ db, masterKey: randomBytes(32) }), providers: { quiet: { local: false, price: { input: 10, output: 50 }, make: async () => ({ languageModel: () => unreported }) } } })
  await models.set('parse-fallback', { model: 'quiet:model', localOnly: false, fallback: null })
  await models.ask('parse-fallback', { system: 'Answer read or ignore.', prompt: 'From: alerts@bank.example' })
  const { spentMicros } = await models.spend()
  // A made-up model priced by its provider at $10 in, $50 out: the request is under a hundred bytes, so 1,000 to 1,100
  // tokens in, and 1,000 out.
  expect(spentMicros).toBeGreaterThanOrEqual(1000 * 10 + 1000 * 50)
  expect(spentMicros).toBeLessThanOrEqual(1100 * 10 + 1000 * 50)
})

test('at the cap no cloud call is sent, for any job, and the job is unavailable as with no model; a local model still answers (ASK-24)', async () => {
  const s = await start((url) =>
    url.includes('ollama') ? Response.json({ id: 'x', object: 'chat.completion', created: 0, model: 'qwen3', choices: [{ index: 0, message: { role: 'assistant', content: 'ignore' }, finish_reason: 'stop' }] }) : Response.json({ ...ANSWER, usage: { input_tokens: 1000, output_tokens: 200 } }),
  )
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  // Room for one call's worst case (about 600 here: a few hundred bytes and 1,000 tokens in, 1,000 out), not two.
  await s.models.setCap(700)
  await s.ask()
  expect(s.hosts).toEqual(['api.anthropic.com'])
  // 200 spent: the next call's worst case would pass the cap.
  await expect(s.ask()).rejects.toThrow(OverCap)
  await expect(s.models.ask('categorise', { system: 'x', prompt: 'y' })).rejects.toThrow(OverCap)
  expect(s.hosts).toEqual(['api.anthropic.com'])
  await s.models.set('parse-fallback', { model: 'ollama:qwen3', localOnly: false, fallback: null })
  expect(await s.ask()).toMatchObject({ text: 'ignore' })
  expect((await s.models.spend()).spentMicros).toBe(200)
})

test('spend is kept: a restarted server counts what was spent before it (ASK-24)', async () => {
  const s = await start(() => Response.json({ ...ANSWER, usage: { input_tokens: 1000, output_tokens: 200 } }))
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await s.models.setCap(1500)
  await s.ask()
  await s.db.destroy()
  const again = await start(undefined, undefined, s.clock, s.dataDir)
  expect(await again.models.spend()).toMatchObject({ spentMicros: 200, capMicros: 1500 })
})

test("spend is counted per calendar month in the Almirah's time zone (ASK-24)", async () => {
  // 20:00 UTC on 30 November is 01:30 on 1 December in India.
  const s = await start(() => Response.json({ ...ANSWER, usage: { input_tokens: 1000, output_tokens: 200 } }), undefined, { now: Date.parse('2026-11-30T18:00:00Z') })
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await s.ask()
  expect(await s.models.spend()).toMatchObject({ month: '2026-11', spentMicros: 200 })
  s.clock.now = Date.parse('2026-11-30T20:00:00Z')
  expect(await s.models.spend()).toMatchObject({ month: '2026-12', spentMicros: 0 })
})

test('calls sent together cannot pass the cap: each holds its worst case until it is counted (ASK-24)', async () => {
  let release = () => {}
  const waiting = new Promise<void>((resolve) => (release = resolve))
  const s = await start(async () => {
    await waiting
    return Response.json({ ...ANSWER, usage: { input_tokens: 1000, output_tokens: 200 } })
  })
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  // Room for one worst case (about 600), not two.
  await s.models.setCap(1000)
  const both = Promise.allSettled([s.ask(), s.ask()])
  await new Promise((resolve) => setTimeout(resolve, 50))
  release()
  const [first, second] = await both
  expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected'])
  expect(s.hosts).toEqual(['api.anthropic.com'])
})

// The guard (review findings 1, 2, 11, 12): before every provider attempt, the job's setting as it is at that instant, the
// prompt's own need to stay local, and Discovery's local-or-nothing rule are checked again.

const OLLAMA_REPLY = { id: 'x', object: 'chat.completion', created: 0, model: 'qwen3', choices: [{ index: 0, message: { role: 'assistant', content: 'ignore' }, finish_reason: 'stop' }] }

test('a fallback read before the first attempt is not used once the job is made local-only meanwhile (review finding 2)', async () => {
  let s: Awaited<ReturnType<typeof start>>
  s = await start(async (url) => {
    if (!url.includes('ollama')) return Response.json(ANSWER)
    // While the local model is being asked, and fails, a Full Member makes the job local-only.
    await s.models.set('parse-fallback', { model: 'ollama:qwen3', localOnly: true, fallback: 'anthropic:claude-haiku-5-5' })
    return new Response('down', { status: 503 })
  })
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await s.models.set('parse-fallback', { model: 'ollama:qwen3', localOnly: false, fallback: 'anthropic:claude-haiku-5-5' })
  await expect(s.ask()).rejects.toThrow(Unavailable)
  expect(s.hosts).toEqual(['ollama.example.test:11434'])
})

test('a prompt that must stay local goes to no cloud model, whatever the setting says when it is sent (review finding 2)', async () => {
  const s = await start()
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await expect(s.models.ask('parse-fallback', { system: 'x', prompt: 'Your OTP is 482913' }, { local: true })).rejects.toThrow(Unavailable)
  expect(s.hosts).toEqual([])
})

test('Discovery asks no cloud model, as its model or its fallback, whatever its setting (review finding 1)', async () => {
  const s = await start((url) => (url.includes('ollama') ? new Response('down', { status: 503 }) : Response.json(ANSWER)))
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  for (const setting of [{ model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: null }, { model: 'ollama:qwen3', localOnly: false, fallback: 'anthropic:claude-haiku-5-5' }]) {
    await s.models.set('discovery', setting)
    await expect(s.models.ask('discovery', { system: 'x', prompt: 'From: alerts@samplecard.example' })).rejects.toThrow(Unavailable)
  }
  expect(s.hosts.filter((host) => host === 'api.anthropic.com')).toEqual([])
})

test('a provider name is looked up among the providers themselves, never an inherited property (review finding 12)', async () => {
  const s = await start()
  await s.models.set('parse-fallback', { model: 'constructor:model', localOnly: false, fallback: null })
  await expect(s.ask()).rejects.toThrow(Unavailable)
})

test('a cloud attempt refused at the cap does not use up the call a local fallback needs (review finding 11)', async () => {
  const s = await start((url) => (url.includes('ollama') ? Response.json(OLLAMA_REPLY) : Response.json(ANSWER)))
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await s.models.setCap(0)
  await s.models.set('parse-fallback', { model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: 'ollama:qwen3' })
  expect(await s.models.ask('parse-fallback', { system: 'x', prompt: 'y' }, { budget: { calls: 1 } })).toMatchObject({ text: 'ignore', model: 'ollama:qwen3' })
})

// The cap must hold (review findings 3, 4, 5): reservations are stored with the month they were made in, an outcome that
// is not known is counted at its worst case, and prices and usage are checked.

const haiku = { input: 1000, output: 200 }
/** A hold of 1,000 tokens in and 1,000 out at Haiku 5.5's rates. */
const WORST = 1000 * 0.1 + 1000 * 0.5

test('a reservation is stored: a server that stops before a call is counted still counts it at its worst case (review finding 3)', async () => {
  const s = await start()
  expect(await s.models.meter.hold('parse-fallback', 'anthropic:claude-haiku-5-5', 1000, 1000)).toHaveProperty('settle')
  await s.db.destroy()
  const again = await start(undefined, undefined, s.clock, s.dataDir)
  expect((await again.models.spend()).spentMicros).toBe(WORST)
})

test("a call held in one month is counted in that month, and never against the next (review finding 3)", async () => {
  const s = await start(undefined, undefined, { now: Date.parse('2026-11-30T18:00:00Z') })
  await s.models.setCap(WORST)
  const held = await s.models.meter.hold('parse-fallback', 'anthropic:claude-haiku-5-5', 1000, 1000)
  s.clock.now = Date.parse('2026-11-30T20:00:00Z')
  // December has room for a call of its own while November's is still out.
  expect(await s.models.meter.hold('parse-fallback', 'anthropic:claude-haiku-5-5', 1000, 1000)).toHaveProperty('settle')
  if (!('settle' in held)) throw new Error('not held')
  await held.settle({ inputTokens: haiku.input, outputTokens: haiku.output })
  expect((await s.models.spend()).spentMicros).toBe(WORST)
  s.clock.now = Date.parse('2026-11-30T18:00:00Z')
  expect((await s.models.spend()).spentMicros).toBe(200)
})

test('a reply the provider sent but that cannot be read is counted at its worst case, not as unsent (review finding 4)', async () => {
  for (const reply of [() => new Response('{"id": "msg_made_up", "content": [', { status: 200, headers: { 'content-type': 'application/json' } }), () => Response.json({ ...ANSWER, content: [{ type: 'text', text: 'read '.repeat(100_000) }] })]) {
    const s = await start(reply)
    await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
    await expect(s.ask()).rejects.toThrow(Unavailable)
    expect((await s.models.spend()).spentMicros).toBeGreaterThanOrEqual(WORST)
  }
})

test('a definite refusal, or a provider that cannot be reached, is counted at nothing (review finding 4)', async () => {
  const refused = await start(() => Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529 }))
  await refused.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await expect(refused.ask()).rejects.toThrow(Unavailable)
  expect((await refused.models.spend()).spentMicros).toBe(0)
  const unreachable = await start(() => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) })))
  await unreachable.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await expect(unreachable.ask()).rejects.toThrow(Unavailable)
  expect((await unreachable.models.spend()).spentMicros).toBe(0)
})

test('a price table with a rate that is not a number, or an unlisted rate below a listed one, refuses every cloud call and says why (review finding 5)', async () => {
  for (const prices of [
    { updated: '2026-11-03', models: { 'anthropic:claude-haiku-5-5': { input: 'cheap', output: 0.5 } }, unlisted: { input: 10, output: 50 } },
    { updated: '2026-11-03', models: { 'anthropic:claude-haiku-5-5': { input: 0.1, output: 0.5 } }, unlisted: { input: 0.01, output: 50 } },
    { updated: '2026-11-03', models: {} },
  ]) {
    const s = await start(undefined, undefined, undefined, undefined, prices)
    await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
    await expect(s.ask()).rejects.toThrow(OverCap)
    expect(s.hosts).toEqual([])
    expect((await s.models.spend()).problem).toMatch(/^The price table could not be used, so no cloud model is asked: /)
  }
})

test('usage that is negative or not a whole number is counted at the worst case, so spend never goes down (review finding 5)', async () => {
  for (const usage of [{ input_tokens: -100_000, output_tokens: 200 }, { input_tokens: 1000, output_tokens: 1.5 }]) {
    const s = await start(() => Response.json({ ...ANSWER, usage }))
    await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
    await s.ask()
    expect((await s.models.spend()).spentMicros).toBeGreaterThan(0)
  }
  const s = await start(() => Response.json({ ...ANSWER, usage: { input_tokens: -100_000, output_tokens: 200 } }))
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await s.ask()
  // The request's own bytes and 1,000 tokens in, 200 out.
  expect((await s.models.spend()).spentMicros).toBeGreaterThanOrEqual(1000 * 0.1 + 200 * 0.5)
})

test('a cloud model not in the price table is asked only once a Full Member has said to count it at the dearest rate (review finding 5)', async () => {
  const s = await start(() => Response.json({ id: 'x', object: 'response', created_at: 0, status: 'completed', model: 'gpt-6-luna', output: [{ type: 'message', id: 'm', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: 'read', annotations: [] }] }], usage: { input_tokens: 1000, output_tokens: 200, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } }))
  await s.secrets.set('openai-api-key', ALMIRAH, 'made-up-key')
  await s.models.set('parse-fallback', { model: 'openai:gpt-6-luna', localOnly: false, fallback: null })
  await expect(s.ask()).rejects.toThrow(OverCap)
  expect(s.hosts).toEqual([])
  await s.models.priceAtDearest('openai:gpt-6-luna')
  expect(await s.ask()).toMatchObject({ text: 'read' })
  // $10 in and $50 out a million tokens.
  expect((await s.models.spend()).spentMicros).toBe(1000 * 10 + 200 * 50)
})

test('a job made local-only while a cloud attempt waits to be sent sends nothing, and its hold is released as unbilled (final review, privacy 8)', async () => {
  const s = await start()
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  await s.models.set('ask', { model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: null })
  // The caller's hook runs after the setting was checked; meanwhile a Full Member makes the job local-only.
  const before = () => s.models.set('ask', { model: 'anthropic:claude-haiku-5-5', localOnly: true, fallback: null })
  await expect(s.models.step('ask', { system: 'Made-up', messages: [{ role: 'user', content: 'Made-up question' }], tools: [] }, { before })).rejects.toThrow(Unavailable)
  expect(s.hosts).toEqual([])
  expect((await s.models.spend()).spentMicros).toBe(0)
})
