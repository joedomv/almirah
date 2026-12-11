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
  /** Chooses a model for Ask; answers the trial's run. */
  const choose = async (setting: { model: string; localOnly: boolean; fallback: string | null }) => {
    const res = await s.app.request('/api/settings/models/ask', s.signedIn(json('PUT', setting)))
    const body: { run?: string; error?: string } = await res.json()
    return { status: res.status, run: body.run ?? '', error: body.error }
  }
  const confirm = (run: string) => s.app.request(`/api/settings/models/ask/trial?run=${run}`, s.signedIn(json('POST')))
  const cancel = (run: string) => s.app.request(`/api/settings/models/ask/trial?run=${run}`, s.signedIn(json('DELETE')))
  return { ...s, asker, local, candidate, ask, settings, trial, run, choose, confirm, cancel }
}

test('at 100% of the cap, Ask is refused with a clear message and sends nothing (acceptance 9, ASK-24)', async () => {
  const s = await start()
  await s.models.setCap(0)
  const res = await s.ask()
  expect(res.status).toBe(429)
  expect((await errorOf(res))).toBe("This month's spending cap for cloud models is reached, so Ask cannot use its model until next month or until a Full Member raises the cap.")
  expect(s.asker.requests).toEqual([])
})

type Tried = { model: string; answered: boolean; passed: number; total: number; costMicros: number; failed?: string }
type Trial = { run: string; model: string; localOnly: boolean; fallback: string | null; state: string; results: Tried[]; allowanceMicros: number; costMicros: number; message: string | null }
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
  const { status, run } = await s.choose(CANDIDATE)
  expect(status).toBe(202)
  // Nothing was asked inside the request, and nothing has changed yet.
  expect(s.candidate.requests).toEqual([])
  expect(await s.trial()).toMatchObject({ ...CANDIDATE, run, state: 'running', allowanceMicros: 2_000_000 })
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
  await s.run()
  // One request for each of the 22 questions but the two planning ones, which no model is asked (#61) and which pass on
  // their fixed answer; the made-up model answers none of the others right.
  expect(s.candidate.requests).toHaveLength(20)
  const scored = await s.trial()
  expect(scored).toMatchObject({ ...CANDIDATE, state: 'scored', results: [{ model: 'candidate:model', answered: true, passed: 2, total: 22 }] })
  expect(scored?.costMicros).toBeGreaterThan(0)
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
  expect((await s.confirm(run)).status).toBe(200)
  expect(await s.models.settingOf('ask')).toEqual(CANDIDATE)
  expect(await s.trial()).toBeNull()
})

test('the eval sends only the synthetic Almirah, and counts toward the cap as its own line (ASK-23, ASK-24)', async () => {
  const s = await start()
  await s.choose(CANDIDATE)
  await s.run()
  const sent = s.candidate.requests.join('\n')
  expect(sent).toContain('Person A')
  for (const ours of ['The Example Family', 'Asha Example', 'asha@example.test']) expect(sent).not.toContain(ours)
  // Counted only for the chosen model's 20 requests, at its own price: the scripted pass that judges it sends nothing.
  const costMicros = (await s.trial())?.costMicros
  expect((await s.models.spend()).byJob.eval).toBe(costMicros)
  expect(costMicros).toBe(20 * (1 * 10 + 1 * 50))
})

test('cancelling leaves the old model in place, before the eval runs or while it runs (acceptance 8)', async () => {
  const s = await start()
  const first = await s.choose(CANDIDATE)
  expect((await s.cancel(first.run)).status).toBe(204)
  await s.run()
  expect(s.candidate.requests).toEqual([])
  expect(await s.trial()).toBeNull()
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
  // Cancelled from the screen while the third question is being asked: no question after it is sent.
  let run = ''
  s.candidate.script = async () => {
    if (s.candidate.requests.length === 3) await s.cancel(run)
    return { text: 'I cannot tell from here.' }
  }
  run = (await s.choose(CANDIDATE)).run
  await s.run()
  expect(s.candidate.requests).toHaveLength(3)
  expect(await s.trial()).toBeNull()
  expect((await s.confirm(run)).status).toBe(409)
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
})

test('a model that cannot be reached shows a plain failure and changes nothing (ASK-23)', async () => {
  const s = await start()
  s.candidate.down = true
  const { run } = await s.choose(CANDIDATE)
  await s.run()
  // It stops at the first question.
  expect(s.candidate.requests).toHaveLength(1)
  expect(await s.trial()).toMatchObject({ state: 'failed', message: 'candidate:model: It could not be reached, so it was not scored. Check its key or that it is running, and try again.', results: [{ model: 'candidate:model', answered: false }] })
  expect((await s.confirm(run)).status).toBe(409)
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
})

test('an eval stops at the cap like any other cloud call (ASK-24)', async () => {
  const s = await start()
  await s.app.request('/api/settings/usage', s.signedIn(json('PUT', { capUsd: 0 })))
  await s.choose(CANDIDATE)
  await s.run()
  expect(s.candidate.requests).toEqual([])
  expect(await s.trial()).toMatchObject({ state: 'failed', message: "candidate:model: This month's spending cap for cloud models is reached, so Ask cannot use its model until next month or until a Full Member raises the cap." })
})

test("changing only whether Ask is local-only needs no eval: no new model is chosen (ASK-23)", async () => {
  const s = await start()
  await s.models.set('ask', { model: 'local:model', localOnly: false, fallback: null })
  const res = await s.app.request('/api/settings/models/ask', s.signedIn(json('PUT', { model: 'local:model', localOnly: true, fallback: null })))
  expect(res.status).toBe(200)
  expect(await s.models.settingOf('ask')).toEqual({ model: 'local:model', localOnly: true, fallback: null })
})

test('a conversation already marked local-only stays so after the settings change, though the new model falls back to a local one (ASK-16, ASK-21, review finding 14)', async () => {
  const s = await start()
  await s.models.set('ask', { model: 'local:model', localOnly: false, fallback: null })
  // A question holding what looks like a code goes to the local model only, and marks its conversation.
  const first = await s.ask('Which payment had the reference 4417 2093?')
  expect(first.status).toBe(200)
  const { conversationId }: { conversationId: string } = await first.json()
  expect(s.local.requests).toHaveLength(1)
  // Ask then gets a cloud model with the local one as its fallback, as a Full Member would set it.
  await s.models.set('ask', { model: 'candidate:model', localOnly: false, fallback: 'local:model' })
  const next = await s.app.request('/api/ask', s.signedIn(json('POST', { question: 'And the one before it?', conversationId })))
  expect(next.status).toBe(200)
  expect(s.candidate.requests).toEqual([])
  expect(s.local.requests).toHaveLength(2)
})

// The trial (review findings 6 to 9).

test('confirming or cancelling acts only on the trial the Member was shown, by its run (review finding 7)', async () => {
  const s = await start()
  const a = await s.choose(CANDIDATE)
  await s.run()
  // Meanwhile another Full Member tries a different model.
  const b = await s.choose({ model: 'local:model', localOnly: false, fallback: null })
  await s.run()
  expect((await s.confirm(a.run)).status).toBe(409)
  expect((await s.cancel(a.run)).status).toBe(409)
  expect(await s.models.settingOf('ask')).toEqual(ASKER)
  expect((await s.confirm(b.run)).status).toBe(200)
  expect(await s.models.settingOf('ask')).toEqual({ model: 'local:model', localOnly: false, fallback: null })
})

test('a trial expires after a day, and when the setting it was started against changes (review finding 7)', async () => {
  const s = await start()
  const late = await s.choose(CANDIDATE)
  await s.run()
  s.clock.now += 25 * 60 * 60_000
  expect(await s.trial()).toMatchObject({ state: 'expired' })
  expect((await s.confirm(late.run)).status).toBe(409)
  const moved = await s.choose(CANDIDATE)
  await s.run()
  await s.models.set('ask', { model: 'asker:model', localOnly: false, fallback: 'local:model' })
  expect((await s.confirm(moved.run)).status).toBe(409)
  expect(await s.models.settingOf('ask')).toEqual({ model: 'asker:model', localOnly: false, fallback: 'local:model' })
})

test('each changed model is tried alone, with its own score, whether it answered, and its cost: a fallback never earns credit for the model (review finding 8)', async () => {
  const s = await start()
  const both = { model: 'candidate:model', localOnly: false, fallback: 'local:model' }
  await s.choose(both)
  await s.run()
  const trial = await s.trial()
  expect(trial).toMatchObject({ ...both, state: 'scored' })
  expect(trial?.results.map(({ model, answered, total }) => ({ model, answered, total }))).toEqual([
    { model: 'candidate:model', answered: true, total: 22 },
    { model: 'local:model', answered: true, total: 22 },
  ])
  expect(trial?.results[1]?.costMicros).toBe(0)
  // A model that cannot be reached is not scored, though its fallback would have answered for it.
  const t = await start()
  t.candidate.down = true
  await t.choose(both)
  await t.run()
  expect(await t.trial()).toMatchObject({ state: 'failed', results: [{ model: 'candidate:model', answered: false }] })
  expect(t.local.requests).toEqual([])
})

test("a trial has its own allowance, the lower of what is left under the cap and $2, and stops when it is spent (review finding 9)", async () => {
  const s = await start()
  // Each request now costs $0.50: 50,000 tokens in at $10 a million.
  s.candidate.usage = { input: 50_000, output: 0 }
  await s.choose(CANDIDATE)
  await s.run()
  const trial = await s.trial()
  expect(trial).toMatchObject({ state: 'failed', message: 'candidate:model: The Model trial has spent its allowance, so this question was not answered.' })
  expect(trial?.costMicros).toBeLessThanOrEqual(2_000_000)
  expect(s.candidate.requests.length).toBeLessThan(20)
  await s.app.request('/api/settings/usage', s.signedIn(json('PUT', { capUsd: (trial?.costMicros ?? 0) / 1_000_000 + 0.5 })))
  await s.choose({ model: 'local:model', localOnly: false, fallback: null })
  expect(await s.trial()).toMatchObject({ allowanceMicros: 500_000 })
})

test('a trial stops at its deadline, under the job runner\'s health limit, and one cut off is marked failed, never run again (review finding 9)', async () => {
  const s = await start()
  s.candidate.script = () => {
    s.clock.now += 5 * 60_000
    return { text: 'I cannot tell from here.' }
  }
  await s.choose(CANDIDATE)
  await s.run()
  expect(await s.trial()).toMatchObject({ state: 'failed', message: 'candidate:model: The eval ran out of time before it finished.' })
  expect(s.candidate.requests).toHaveLength(2)
  const cut = await s.choose(CANDIDATE)
  await s.db.updateTable('model_trial').set({ attempted: 1 }).where('run', '=', cut.run).execute()
  const sent = s.candidate.requests.length
  await s.run()
  expect(await s.trial()).toMatchObject({ state: 'failed', message: 'The eval was cut off before it finished. Try again.' })
  expect(s.candidate.requests).toHaveLength(sent)
})

test('a cloud model is never tried while Ask is local-only: local-only is turned off first, as its own change; and made local-only during a trial, Ask sends the trial no further (review finding 6)', async () => {
  const s = await start()
  await s.models.set('ask', { model: 'local:model', localOnly: true, fallback: null })
  expect(await s.choose(CANDIDATE)).toMatchObject({ status: 400, error: "Change whether Ask is local-only on its own first, then choose its model: a cloud model is never tried while Ask is local-only." })
  await s.models.set('ask', ASKER)
  s.candidate.script = async () => {
    if (s.candidate.requests.length === 3) await s.models.set('ask', { model: 'local:model', localOnly: true, fallback: null })
    return { text: 'I cannot tell from here.' }
  }
  await s.choose(CANDIDATE)
  await s.run()
  expect(s.candidate.requests).toHaveLength(3)
})

test('a cloud model not in the price table is refused until a Full Member says to count it at the dearest rate (review finding 5)', async () => {
  const s = await start()
  const res = await s.app.request('/api/settings/models/categorise', s.signedIn(json('PUT', { model: 'openai:gpt-6-luna', localOnly: false, fallback: null })))
  expect(res.status).toBe(400)
  expect(await errorOf(res)).toBe('openai:gpt-6-luna is not in the price table. Count it at the dearest rate first, or choose another model.')
  expect((await s.app.request('/api/settings/prices/dearest', s.signedIn(json('POST', { model: 'openai:gpt-6-luna' })))).status).toBe(204)
  expect((await s.app.request('/api/settings/models/categorise', s.signedIn(json('PUT', { model: 'openai:gpt-6-luna', localOnly: false, fallback: null })))).status).toBe(200)
})

test('a Limited Member is told only that Ask is not available, never why; a Full Member is told it is the cap, at any step (review finding 11)', async () => {
  const s = await start()
  const kavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  await s.models.setCap(0)
  const res = await s.ask('What did I spend on books?', kavi)
  expect(res.status).toBe(429)
  expect(await errorOf(res)).toBe('Ask is not available right now.')
  // The cap reached after a tool round is still the cap, not an ordinary answer that could not be given.
  await s.models.setCap(10_000_000)
  s.asker.script = async ({ step }) => {
    if (step === 1) {
      await s.models.setCap(0)
      return { calls: [{ name: 'accounts', input: { scope: 'almirah' } }] }
    }
    return { text: 'Nothing to count here.' }
  }
  const later = await s.ask()
  expect(later.status).toBe(429)
  expect(await errorOf(later)).toMatch(/^This month's spending cap for cloud models is reached/)
})

test("spend is shown to a Full Member in whole dollars as of the end of yesterday, so today's questions cannot be told from it; the cap itself is held on exact figures (review finding 10)", async () => {
  const s = await start()
  s.asker.usage = { input: 150_000, output: 0 }
  // Yesterday, in IST: $1.50 of Ask.
  await s.ask()
  s.clock.now += 24 * 60 * 60_000
  // Today: another $1.50, not shown yet.
  await s.ask()
  const usage: { asOf: string | null; totalDollars: number; byJob: Record<string, number>; reached: boolean } = await (await s.app.request('/api/settings/usage', s.signedIn())).json()
  expect(usage).toMatchObject({ totalDollars: 2, byJob: { ask: 2 }, reached: false })
  expect(JSON.stringify(usage)).not.toMatch(/spentMicros|1500000|3000000/)
  expect((await s.models.spend()).spentMicros).toBe(3_000_000)
})
