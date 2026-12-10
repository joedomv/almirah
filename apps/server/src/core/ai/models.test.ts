import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import pkg from '../../../package.json' with { type: 'json' }
import { migrations } from '../../app.ts'
import { openDatabase } from '../db/open.ts'
import { ALMIRAH, createSecrets } from '../secrets/secrets.ts'
import { createModels, Unavailable } from './models.ts'

// A model per job (ASK-20 to ASK-22, ASK-25). No real model is reached: every provider's requests go to a recording fetch.

const ANSWER = { id: 'msg_made_up', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'read' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }

/** Where each made-up host name resolves: the Ollama on the home network, and one on the internet. */
const DNS: Record<string, string[]> = { 'ollama.example.test': ['192.168.1.20'], 'public-ollama.example.test': ['203.0.113.7'], 'mixed.example.test': ['192.168.1.21', '203.0.113.8'] }

async function start(answers: (url: string) => Response = () => Response.json(ANSWER), ollamaUrl = 'http://ollama.example.test:11434/v1') {
  const db = await openDatabase({ dataDir: mkdtempSync(join(tmpdir(), 'almirah-')), version: pkg.version, migrations })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })
  const hosts: string[] = []
  const requests: { url: string; headers: Headers; body: string }[] = []
  // Like the platform's fetch: it follows a redirect unless told not to.
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input)
    hosts.push(new URL(url).host)
    requests.push({ url, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? init.body : '' })
    const res = answers(url)
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location && init?.redirect !== 'manual' && init?.redirect !== 'error') return fetch(location, init)
    if (res.status >= 300 && res.status < 400 && init?.redirect === 'error') throw new TypeError('redirect')
    return res
  }
  const lookup = async (host: string) => DNS[host] ?? (/^[\d.]+$/.test(host) ? [host] : [])
  const models = createModels({ db, secrets, fetch, lookup, ollamaUrl })
  const ask = () => models.ask('parse-fallback', { system: 'Answer read or ignore.', prompt: 'From: alerts@bank.example\nSubject: made-up' })
  return { db, secrets, models, hosts, requests, ask }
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
