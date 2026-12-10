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

async function start(answers: (url: string) => Response = () => Response.json(ANSWER)) {
  const db = await openDatabase({ dataDir: mkdtempSync(join(tmpdir(), 'almirah-')), version: pkg.version, migrations })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })
  const hosts: string[] = []
  const fetch = async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    hosts.push(new URL(url).host)
    return answers(url)
  }
  const models = createModels({ db, secrets, fetch, ollamaUrl: 'http://ollama.example.test:11434/v1' })
  const ask = () => models.ask('parse-fallback', { system: 'Answer read or ignore.', prompt: 'From: alerts@bank.example\nSubject: made-up' })
  return { db, secrets, models, hosts, ask }
}

test('with nothing set, the Parse fallback job asks Haiku 5.5 on Anthropic, with the Almirah\'s Anthropic key (ASK-20, ASK-25)', async () => {
  const s = await start()
  await s.secrets.set('anthropic-api-key', ALMIRAH, 'made-up-key')
  expect(await s.ask()).toEqual({ text: 'read', model: 'anthropic:claude-haiku-5-5' })
  expect(s.hosts).toEqual(['api.anthropic.com'])
})

test('a job uses the model set for it, written provider:model (ASK-20)', async () => {
  const s = await start(() => Response.json({ id: 'x', object: 'chat.completion', created: 0, model: 'qwen3', choices: [{ index: 0, message: { role: 'assistant', content: 'ignore' }, finish_reason: 'stop' }] }))
  await s.models.set('parse-fallback', { model: 'ollama:qwen3', localOnly: true, fallback: null })
  expect(await s.ask()).toEqual({ text: 'ignore', model: 'ollama:qwen3' })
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
  expect(await s.ask()).toEqual({ text: 'read', model: 'anthropic:claude-haiku-5-5' })
})

test('a cloud provider with no key set is unavailable, and is never called (CAP-25)', async () => {
  const s = await start()
  await expect(s.ask()).rejects.toThrow(Unavailable)
  expect(s.hosts).toEqual([])
})
