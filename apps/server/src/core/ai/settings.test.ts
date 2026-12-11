import { expect, test } from 'vitest'
import { fakeAsker, jsonInit as json, startSignedIn } from '../../test-support.ts'

// Model settings and the spending cap (ASK-20 to ASK-25; acceptance 7, 8 and 9 of the Ask spec). Every value is made up.

/** Asha (Full) and Ravi; Ask's model is `asker:model`, a cloud model; `local:model` is a local one. */
async function start() {
  const asker = fakeAsker(() => ({ text: 'Nothing to count here.' }))
  const local = fakeAsker(() => ({ text: 'Answered on this machine.' }), true)
  const s = await startSignedIn(undefined, undefined, undefined, undefined, { asker: asker.provider, local: local.provider })
  await s.models.set('ask', { model: 'asker:model', localOnly: false, fallback: null })
  const ask = (question = 'What did we spend on books?', as = s.signedIn) => s.app.request('/api/ask', as(json('POST', { question })))
  return { ...s, asker, local, ask }
}

test('at 100% of the cap, Ask is refused with a clear message and sends nothing (acceptance 9, ASK-24)', async () => {
  const s = await start()
  await s.models.setCap(0)
  const res = await s.ask()
  expect(res.status).toBe(429)
  expect(((await res.json()) as { error: string }).error).toBe("This month's spending cap for cloud models is reached, so Ask cannot use its model until next month or until a Full Member raises the cap.")
  expect(s.asker.requests).toEqual([])
})

type Settings = { jobs: { job: string; model: string; localOnly: boolean; fallback: string | null; localOrNothing: boolean; evaluated: boolean; trial: unknown }[]; providers: { name: string; local: boolean; keySet: boolean | null }[] }

test('a Full Member sees every job with its model, and each provider with whether its key is set, never the key (ASK-20, ASK-25)', async () => {
  const s = await start()
  await s.app.request('/api/secrets/anthropic-api-key', s.signedIn(json('PUT', { value: 'made-up-anthropic-key' })))
  const res = await s.app.request('/api/settings/models', s.signedIn())
  expect(res.status).toBe(200)
  const text = await res.text()
  expect(text).not.toContain('made-up-anthropic-key')
  const body: Settings = JSON.parse(text)
  // Every job the code defines has a row: a job added later without one fails here.
  expect(body.jobs.map((row) => row.job).sort()).toEqual(['ask', 'categorise', 'discovery', 'parse-fallback'])
  expect(body.jobs.find((row) => row.job === 'categorise')).toMatchObject({ model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: null, evaluated: false, trial: null })
  expect(body.jobs.find((row) => row.job === 'ask')).toMatchObject({ model: 'asker:model', evaluated: true })
  expect(body.jobs.find((row) => row.job === 'discovery')).toMatchObject({ localOrNothing: true })
  expect(body.providers).toEqual(
    expect.arrayContaining([
      { name: 'anthropic', local: false, keySet: true },
      { name: 'openai', local: false, keySet: false },
      { name: 'ollama', local: true, keySet: null },
    ]),
  )
})

test('a Limited Member sees nothing of models, keys, spend or the cap, and changes none of it (ASK-23)', async () => {
  const s = await start()
  const kavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  for (const [path, init] of [
    ['/api/settings/models', undefined],
    ['/api/settings/usage', undefined],
    ['/api/settings/models/categorise', json('PUT', { model: 'ollama:qwen3', localOnly: true, fallback: null })],
    ['/api/settings/models/ask/trial', json('POST')],
    ['/api/settings/models/ask/trial', json('DELETE')],
    ['/api/settings/usage', json('PUT', { capUsd: 50 })],
  ] as const) {
    expect((await s.app.request(path, kavi(init))).status, path).toBe(403)
  }
})

test('a model is checked against the providers the server knows; no address can be given (ASK-20)', async () => {
  const s = await start()
  for (const body of [
    { model: 'elsewhere:model', localOnly: false, fallback: null },
    { model: 'anthropic:', localOnly: false, fallback: null },
    { model: 'anthropic:claude haiku', localOnly: false, fallback: null },
    { model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: 'http://169.254.169.254/latest' },
    { model: 'ollama:qwen3', localOnly: false, fallback: null, baseUrl: 'http://10.0.0.5:8080/v1' },
    { model: 'ollama:qwen3', localOnly: 'yes', fallback: null },
    'ollama:qwen3',
  ]) {
    expect((await s.app.request('/api/settings/models/categorise', s.signedIn(json('PUT', body)))).status, JSON.stringify(body)).toBe(400)
  }
  expect((await s.app.request('/api/settings/models/nothing', s.signedIn(json('PUT', { model: 'ollama:qwen3', localOnly: false, fallback: null })))).status).toBe(404)
  expect(await s.models.settingOf('categorise')).toEqual({ model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: null })
})

test('a job marked local-only refuses a cloud model as its model or its fallback when it is saved (ASK-21)', async () => {
  const s = await start()
  for (const body of [
    { model: 'anthropic:claude-haiku-5-5', localOnly: true, fallback: null },
    { model: 'ollama:qwen3', localOnly: true, fallback: 'openai:gpt-6-luna' },
  ]) {
    const res = await s.app.request('/api/settings/models/categorise', s.signedIn(json('PUT', body)))
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe('A local-only job may use only local models, as its model and its fallback.')
  }
  const saved = await s.app.request('/api/settings/models/categorise', s.signedIn(json('PUT', { model: 'ollama:qwen3:8b', localOnly: true, fallback: 'local:model' })))
  expect(saved.status).toBe(200)
  expect(await s.models.settingOf('categorise')).toEqual({ model: 'ollama:qwen3:8b', localOnly: true, fallback: 'local:model' })
})

test('Discovery stays local or nothing whatever is chosen: a cloud model may be saved, and is never one it may call (ASK-21)', async () => {
  const s = await start()
  expect((await s.app.request('/api/settings/models/discovery', s.signedIn(json('PUT', { model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: null })))).status).toBe(200)
  expect(await s.models.local('discovery')).toBe(false)
})
