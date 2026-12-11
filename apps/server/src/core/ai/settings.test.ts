import { expect, test } from 'vitest'
import { fakeAsker, jsonInit as json, startSignedIn } from '../../test-support.ts'

// Model settings and the spending cap (ASK-20 to ASK-25; acceptance 7, 8 and 9 of the Ask spec). Every value is made up.

/** A refusal's words. */
const errorOf = async (res: Response) => {
  const body: { error: string } = await res.json()
  return body.error
}

/** Asha (Full) and Ravi; Ask's model is `asker:model`, a cloud model; `local:model` is a local one. */
async function start() {
  const asker = fakeAsker(() => ({ text: 'Nothing to count here.' }))
  const local = fakeAsker(() => ({ text: 'Answered on this machine.' }), true)
  // A model a Member may try for Ask: cloud, answering every question without a tool.
  const candidate = fakeAsker(() => ({ text: 'I cannot tell from here.' }))
  const s = await startSignedIn(undefined, undefined, undefined, undefined, { asker: asker.provider, local: local.provider, candidate: candidate.provider })
  await s.models.set('ask', { model: 'asker:model', localOnly: false, fallback: null })
  const ask = (question = 'What did we spend on books?', as = s.signedIn) => s.app.request('/api/ask', as(json('POST', { question })))
  const settings = async () => {
    const body: Settings = await (await s.app.request('/api/settings/models', s.signedIn())).json()
    return body
  }
  const trial = async () => (await settings()).jobs.find((row) => row.job === 'ask')?.trial
  /** Runs what is due, the eval among it. */
  const run = async () => {
    for (let i = 0; i < 3; i++) await s.jobs.tick()
  }
  return { ...s, asker, local, candidate, ask, settings, trial, run }
}

test('at 100% of the cap, Ask is refused with a clear message and sends nothing (acceptance 9, ASK-24)', async () => {
  const s = await start()
  await s.models.setCap(0)
  const res = await s.ask()
  expect(res.status).toBe(429)
  expect((await errorOf(res))).toBe("This month's spending cap for cloud models is reached, so Ask cannot use its model until next month or until a Full Member raises the cap.")
  expect(s.asker.requests).toEqual([])
})

type Trial = { model: string; localOnly: boolean; fallback: string | null; state: string; passed: number | null; total: number | null; costMicros: number; message: string | null }
type Settings = { jobs: { job: string; model: string; localOnly: boolean; fallback: string | null; localOrNothing: boolean; evaluated: boolean; trial: Trial | null }[]; providers: { name: string; local: boolean; keySet: boolean | null }[] }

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
    expect((await errorOf(res))).toBe('A local-only job may use only local models, as its model and its fallback.')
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

const CANDIDATE = { model: 'candidate:model', localOnly: false, fallback: null }
const ASKER = { model: 'asker:model', localOnly: false, fallback: null }

test('choosing a new model for Ask runs the eval first, as a job, and shows its score and cost; the change takes effect only when confirmed (acceptance 8, ASK-23)', async () => {
  const s = await start()
  const res = await s.app.request('/api/settings/models/ask', s.signedIn(json('PUT', CANDIDATE)))
  expect(res.status).toBe(202)
  // Nothing was asked inside the request, and nothing has changed yet.
  expect(s.candidate.requests).toEqual([])
  expect(await s.trial()).toMatchObject({ ...CANDIDATE, state: 'running' })
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
  await s.run()
  // One request for each of the 22 questions but the two planning ones, which no model is asked (#61) and which pass on
  // their fixed answer; the made-up model answers none of the others right.
  expect(s.candidate.requests).toHaveLength(20)
  const scored = await s.trial()
  expect(scored).toMatchObject({ ...CANDIDATE, state: 'scored', passed: 2, total: 22 })
  expect(scored?.costMicros).toBeGreaterThan(0)
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
  expect((await s.app.request('/api/settings/models/ask/trial', s.signedIn(json('POST')))).status).toBe(200)
  expect(await s.models.settingOf('ask')).toEqual(CANDIDATE)
  expect(await s.trial()).toBeNull()
})

test('the eval sends only the synthetic Almirah, and counts toward the cap as its own line (ASK-23, ASK-24)', async () => {
  const s = await start()
  await s.app.request('/api/settings/models/ask', s.signedIn(json('PUT', CANDIDATE)))
  await s.run()
  const sent = s.candidate.requests.join('\n')
  expect(sent).toContain('Person A')
  for (const ours of ['The Example Family', 'Asha Example', 'asha@example.test']) expect(sent).not.toContain(ours)
  const usage: { byJob: Record<string, number> } = await (await s.app.request('/api/settings/usage', s.signedIn())).json()
  // Counted only for the chosen model's 20 requests, at the unlisted price: the scripted pass that judges it sends nothing.
  const costMicros = (await s.trial())?.costMicros
  expect(usage.byJob.eval).toBe(costMicros)
  expect(costMicros).toBe(20 * (1 * 10 + 1 * 50))
})

test('cancelling leaves the old model in place, before the eval runs or while it runs (acceptance 8)', async () => {
  const s = await start()
  await s.app.request('/api/settings/models/ask', s.signedIn(json('PUT', CANDIDATE)))
  expect((await s.app.request('/api/settings/models/ask/trial', s.signedIn(json('DELETE')))).status).toBe(204)
  await s.run()
  expect(s.candidate.requests).toEqual([])
  expect(await s.trial()).toBeNull()
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
  // Cancelled from the screen while the third question is being asked: no question after it is sent.
  s.candidate.script = async () => {
    if (s.candidate.requests.length === 3) await s.app.request('/api/settings/models/ask/trial', s.signedIn(json('DELETE')))
    return { text: 'I cannot tell from here.' }
  }
  await s.app.request('/api/settings/models/ask', s.signedIn(json('PUT', CANDIDATE)))
  await s.run()
  expect(s.candidate.requests).toHaveLength(3)
  expect(await s.trial()).toBeNull()
  expect((await s.app.request('/api/settings/models/ask/trial', s.signedIn(json('POST')))).status).toBe(409)
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
})

test('a model that cannot be reached shows a plain failure and changes nothing (ASK-23)', async () => {
  const s = await start()
  s.candidate.down = true
  await s.app.request('/api/settings/models/ask', s.signedIn(json('PUT', CANDIDATE)))
  await s.run()
  // It stops at the first question.
  expect(s.candidate.requests).toHaveLength(1)
  expect(await s.trial()).toMatchObject({ state: 'failed', message: 'candidate:model could not be reached, so it was not scored. Check its key or that it is running, and try again.' })
  expect((await s.app.request('/api/settings/models/ask/trial', s.signedIn(json('POST')))).status).toBe(409)
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
})

test('an eval stops at the cap like any other cloud call (ASK-24)', async () => {
  const s = await start()
  await s.app.request('/api/settings/usage', s.signedIn(json('PUT', { capUsd: 0 })))
  await s.app.request('/api/settings/models/ask', s.signedIn(json('PUT', CANDIDATE)))
  await s.run()
  expect(s.candidate.requests).toEqual([])
  expect(await s.trial()).toMatchObject({ state: 'failed', message: "This month's spending cap for cloud models is reached, so candidate:model was not scored." })
})

test("changing only whether Ask is local-only needs no eval: no new model is chosen (ASK-23)", async () => {
  const s = await start()
  await s.models.set('ask', { model: 'local:model', localOnly: false, fallback: null })
  const res = await s.app.request('/api/settings/models/ask', s.signedIn(json('PUT', { model: 'local:model', localOnly: true, fallback: null })))
  expect(res.status).toBe(200)
  expect(await s.models.settingOf('ask')).toEqual({ model: 'local:model', localOnly: true, fallback: null })
})

test('a conversation already marked local-only stays so after the settings change: its next question goes to no cloud model (ASK-16, ASK-21)', async () => {
  const s = await start()
  await s.models.set('ask', { model: 'local:model', localOnly: false, fallback: null })
  // A question holding what looks like a code goes to the local model only, and marks its conversation.
  const first = await s.ask('Which payment had the reference 4417 2093?')
  expect(first.status).toBe(200)
  const { conversationId }: { conversationId: string } = await first.json()
  expect(s.local.requests).toHaveLength(1)
  // A Full Member then chooses a cloud model for Ask, and confirms it after its eval.
  await s.app.request('/api/settings/models/ask', s.signedIn(json('PUT', CANDIDATE)))
  await s.run()
  expect((await s.app.request('/api/settings/models/ask/trial', s.signedIn(json('POST')))).status).toBe(200)
  const sentBefore = s.candidate.requests.length
  const next = await s.app.request('/api/ask', s.signedIn(json('POST', { question: 'And the one before it?', conversationId })))
  expect(next.status).toBe(400)
  expect(s.candidate.requests).toHaveLength(sentBefore)
})
