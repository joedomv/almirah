// @vitest-environment jsdom
import { JOBS } from '@almirah/server/test-support'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { settled } from '../../test-support'
import type { ModelCalls, ModelSettings, Usage } from '../api'
import { AiModels, SpendNotice } from './AiModels'

// Manage → AI models (ASK-20 to ASK-24; acceptance 8). Every value is made up.

vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: { href: string; children: React.ReactNode; accessibilityLabel: string }) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))
// The provider keys part loads its own list; it has its own test.
vi.mock('./ProviderKeys', () => ({ ProviderKeys: () => null }))

afterEach(cleanup)

type Row = ModelSettings['jobs'][number]
type Trial = NonNullable<Row['trial']>
const NAMES: Record<string, string> = { ask: 'Ask', categorise: 'Categorise', discovery: 'Discovery', 'parse-fallback': 'Parse fallback' }
const row = (job: Row['job'], over: Partial<Row> = {}): Row => ({ job, model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: null, localOrNothing: job === 'discovery', evaluated: job === 'ask', trial: null, ...over })
/** The server's answer: a row for every job the server defines, in its own list (review finding 14). */
const settings = (over: Partial<Record<string, Partial<Row>>> = {}): ModelSettings => ({
  jobs: JOBS.map((job) => row(job, { ...(job === 'ask' ? { model: 'anthropic:claude-sonnet-5-5' } : {}), ...over[job] })),
  providers: [
    { name: 'anthropic', local: false, keySet: true },
    { name: 'openai', local: false, keySet: false },
    { name: 'ollama', local: true, keySet: null },
  ],
  prices: { listed: ['anthropic:claude-haiku-5-5', 'anthropic:claude-sonnet-5-5'], dearest: [], unlisted: { input: 10, output: 50 }, problem: null },
  trialLimitMicros: 2_000_000,
})
const trial = (over: Partial<Trial>): Trial => ({ run: 'made-up-run', model: 'openai:gpt-6-luna', localOnly: false, fallback: null, state: 'running', results: [], allowanceMicros: 2_000_000, costMicros: 0, message: null, ...over })
const usage = (over: Partial<Usage> = {}): Usage => ({ month: '2026-12', capMicros: 10_000_000, reached: false, asOf: '2026-12-10', totalDollars: 1, byJob: { ask: 1, eval: 0 }, nearCap: false, pricesUpdated: '2026-11-03', problem: null, ...over })

const calls = (over: Partial<ModelCalls> = {}): ModelCalls => ({
  load: vi.fn().mockResolvedValue(settings()),
  usage: vi.fn().mockResolvedValue(usage()),
  save: vi.fn().mockResolvedValue(null),
  confirm: vi.fn().mockResolvedValue(null),
  cancel: vi.fn().mockResolvedValue(null),
  setCap: vi.fn().mockResolvedValue(null),
  priceAtDearest: vi.fn().mockResolvedValue(null),
  ...over,
})

test('every job the server defines has its own row, with its model, a local-only switch and a fallback, each labelled (ASK-20 to ASK-22, review finding 14)', async () => {
  render(<AiModels calls={calls()} />)
  await settled()
  expect(JOBS.length).toBeGreaterThan(0)
  for (const job of JOBS) {
    const name = NAMES[job] ?? job
    const group = screen.getByRole('group', { name: `${name} model` })
    within(group).getByLabelText(`${name}: model, written provider:model`)
    within(group).getByRole('switch', { name: `${name}: local models only` })
    within(group).getByLabelText(`${name}: fallback model, empty for none`)
  }
  expect((screen.getByLabelText('Ask: model, written provider:model') as HTMLInputElement).value).toBe('anthropic:claude-sonnet-5-5')
  // Discovery reads personal mail: said in words where its model is chosen.
  within(screen.getByRole('group', { name: 'Discovery model' })).getByText('Discovery reads personal mail, so it only ever uses a local model: with a cloud model chosen, it asks none.')
  screen.getByText('Providers: anthropic (cloud, key set), openai (cloud, key not set), ollama (local, at the address the server was started with).')
})

test("this month's spend is shown against the cap in whole dollars to the end of yesterday, as an estimate from a dated price table, and the cap can be changed (ASK-24, review finding 10)", async () => {
  const c = calls()
  render(<AiModels calls={c} />)
  await settled()
  screen.getByText('This month (2026-12), to the end of 2026-12-10: about $1 of the $10.00 cap.')
  screen.getByText('Ask: about $1')
  screen.getByText('Eval runs: about $0')
  screen.getByText('These are estimates, worked out from what each provider says a call used and a price table last updated on 2026-11-03. Your provider’s bill is the true figure.')
  fireEvent.change(screen.getByLabelText('Monthly cap, in US dollars'), { target: { value: '25' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save the cap' }))
  await settled()
  expect(c.setCap).toHaveBeenCalledWith(25)
})

test('a price table that cannot be used is said plainly (review finding 5)', async () => {
  render(<AiModels calls={calls({ usage: vi.fn().mockResolvedValue(usage({ problem: 'The price table could not be used, so no cloud model is asked: "unlisted" needs an input and an output rate, each a number of dollars, 0 or more.', pricesUpdated: null })) })} />)
  await settled()
  within(screen.getByRole('group', { name: 'Spending' })).getByRole('alert')
  screen.getByText(/^The price table could not be used, so no cloud model is asked/)
})

test('a cloud model not in the price table is counted at the dearest rate only once the Member says so, in words (review finding 5)', async () => {
  const c = calls()
  render(<AiModels calls={c} />)
  await settled()
  const group = screen.getByRole('group', { name: 'Categorise model' })
  fireEvent.change(within(group).getByLabelText('Categorise: model, written provider:model'), { target: { value: 'openai:gpt-6-luna' } })
  within(group).getByText('openai:gpt-6-luna is not in the price table, so its cost cannot be known. It can be used only if it is counted at the dearest rate, $10 a million tokens in and $50 out, which may count more than it costs.')
  fireEvent.click(within(group).getByRole('button', { name: 'Count openai:gpt-6-luna at the dearest rate' }))
  await settled()
  expect(c.priceAtDearest).toHaveBeenCalledWith('openai:gpt-6-luna')
})

test('a new model for Ask is tried on the eval first; each model tried shows its own score and cost, and the Member confirms or cancels the trial shown, by its run (acceptance 8, ASK-23, review findings 7, 8)', async () => {
  const running = settings({ ask: { model: 'anthropic:claude-sonnet-5-5', trial: trial({}) } })
  const scored = settings({ ask: { model: 'anthropic:claude-sonnet-5-5', trial: trial({ state: 'scored', fallback: 'ollama:qwen3', results: [{ model: 'openai:gpt-6-luna', answered: true, passed: 19, total: 22, costMicros: 412_345 }, { model: 'ollama:qwen3', answered: true, passed: 12, total: 22, costMicros: 0 }] }) } })
  const c = calls({ load: vi.fn().mockResolvedValueOnce(settings()).mockResolvedValueOnce(running).mockResolvedValue(scored) })
  render(<AiModels calls={c} />)
  await settled()
  const ask = screen.getByRole('group', { name: 'Ask model' })
  fireEvent.change(within(ask).getByLabelText('Ask: model, written provider:model'), { target: { value: 'openai:gpt-6-luna' } })
  fireEvent.click(within(ask).getByRole('button', { name: 'Save Ask' }))
  await settled()
  expect(c.save).toHaveBeenCalledWith('ask', { model: 'openai:gpt-6-luna', localOnly: false, fallback: null })
  within(ask).getByText('Trying openai:gpt-6-luna on the made-up family’s questions before it is used, spending up to $2.00. Ask keeps anthropic:claude-sonnet-5-5 until you confirm.')
  fireEvent.click(within(ask).getByRole('button', { name: 'Check again' }))
  await settled()
  within(ask).getByText('openai:gpt-6-luna: answered 19 of 22 eval questions right. Cost about $0.41.')
  within(ask).getByText('ollama:qwen3: answered 12 of 22 eval questions right. Cost about $0.00.')
  fireEvent.click(within(ask).getByRole('button', { name: 'Use openai:gpt-6-luna with ollama:qwen3 as fallback for Ask' }))
  await settled()
  expect(c.confirm).toHaveBeenCalledWith('ask', 'made-up-run')
  fireEvent.click(within(ask).getByRole('button', { name: 'Keep anthropic:claude-sonnet-5-5' }))
  await settled()
  expect(c.cancel).toHaveBeenCalledWith('ask', 'made-up-run')
})

test('a model that could not be reached is said plainly beside its name, and nothing changes (ASK-23, review finding 8)', async () => {
  const failed = settings({ ask: { trial: trial({ model: 'ollama:qwen3', state: 'failed', results: [{ model: 'ollama:qwen3', answered: false, passed: 0, total: 0, costMicros: 0, failed: 'It could not be reached, so it was not scored.' }], message: 'ollama:qwen3: It could not be reached, so it was not scored.' }) } })
  const c = calls({ load: vi.fn().mockResolvedValue(failed) })
  render(<AiModels calls={c} />)
  await settled()
  const ask = screen.getByRole('group', { name: 'Ask model' })
  within(ask).getByRole('alert')
  within(ask).getByText('ollama:qwen3: not scored. It could not be reached, so it was not scored. Cost about $0.00.')
  fireEvent.click(within(ask).getByRole('button', { name: 'Dismiss' }))
  await settled()
  expect(c.cancel).toHaveBeenCalledWith('ask', 'made-up-run')
})

test('a refused save is said in words (ASK-21)', async () => {
  render(<AiModels calls={calls({ save: vi.fn().mockResolvedValue('A local-only job may use only local models, as its model and its fallback.') })} />)
  await settled()
  const group = screen.getByRole('group', { name: 'Categorise model' })
  fireEvent.click(within(group).getByRole('switch', { name: 'Categorise: local models only' }))
  fireEvent.click(within(group).getByRole('button', { name: 'Save Categorise' }))
  await settled()
  within(group).getByText('Not done: A local-only job may use only local models, as its model and its fallback.')
})

test('Full Members are told at 80% of the cap and when it is reached, in words about cloud calls, with a way to the settings; below 80%, nothing (ASK-24, review finding 15)', async () => {
  const { unmount } = render(<SpendNotice load={vi.fn().mockResolvedValue(usage())} />)
  await settled()
  expect(screen.queryByRole('group', { name: 'AI spending' })).toBeNull()
  unmount()
  const near = render(<SpendNotice load={vi.fn().mockResolvedValue(usage({ nearCap: true }))} />)
  await settled()
  screen.getByText('AI spending this month is at 80% or more of the $10.00 cap.')
  near.unmount()
  render(<SpendNotice load={vi.fn().mockResolvedValue(usage({ reached: true, nearCap: true }))} />)
  await settled()
  screen.getByText('This month’s AI spending cap of $10.00 is reached. No cloud model is asked until next month or a higher cap: whatever is set to a cloud model waits, and local models keep working.')
  screen.getByRole('link', { name: 'Open AI models' })
})

test('the notice looks again when the settings change, so it does not go stale while Home stays open (review finding 15)', async () => {
  const load = vi.fn().mockResolvedValueOnce(usage()).mockResolvedValue(usage({ nearCap: true }))
  render(<SpendNotice load={load} />)
  await settled()
  expect(screen.queryByRole('group', { name: 'AI spending' })).toBeNull()
  // A Full Member saves the cap on the AI models screen.
  render(<AiModels calls={calls()} />)
  await settled()
  screen.getByText('AI spending this month is at 80% or more of the $10.00 cap.')
})
