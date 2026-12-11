// @vitest-environment jsdom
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
const row = (job: Row['job'], over: Partial<Row> = {}): Row => ({ job, model: 'anthropic:claude-haiku-5-5', localOnly: false, fallback: null, localOrNothing: false, evaluated: false, trial: null, ...over })
const settings = (jobs: Row[] = [row('ask', { model: 'anthropic:claude-sonnet-5-5', evaluated: true }), row('categorise'), row('discovery', { localOrNothing: true }), row('parse-fallback')]): ModelSettings => ({
  jobs,
  providers: [
    { name: 'anthropic', local: false, keySet: true },
    { name: 'openai', local: false, keySet: false },
    { name: 'ollama', local: true, keySet: null },
  ],
})
const usage = (spentMicros = 1_234_567, capMicros = 10_000_000): Usage => ({ month: '2026-12', capMicros, spentMicros, byJob: { ask: 1_200_000, eval: 34_567 }, pricesUpdated: '2026-11-03' })

const calls = (over: Partial<ModelCalls> = {}): ModelCalls => ({
  load: vi.fn().mockResolvedValue(settings()),
  usage: vi.fn().mockResolvedValue(usage()),
  save: vi.fn().mockResolvedValue(null),
  confirm: vi.fn().mockResolvedValue(null),
  cancel: vi.fn().mockResolvedValue(null),
  setCap: vi.fn().mockResolvedValue(null),
  ...over,
})

test('every job the server lists has its own row, with its model, a local-only switch and a fallback, each labelled (ASK-20 to ASK-22)', async () => {
  render(<AiModels calls={calls()} />)
  await settled()
  for (const name of ['Ask', 'Categorise', 'Discovery', 'Parse fallback']) {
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

test("this month's spend is shown against the cap, per job, as an estimate from a dated price table, and the cap can be changed (ASK-24)", async () => {
  const c = calls()
  render(<AiModels calls={c} />)
  await settled()
  screen.getByText('This month (2026-12): $1.23 of the $10.00 cap.')
  screen.getByText('Ask: $1.20')
  screen.getByText('Eval runs: $0.03')
  screen.getByText('These are estimates, worked out from what each provider says a call used and a price table last updated on 2026-11-03. Your provider’s bill is the true figure.')
  fireEvent.change(screen.getByLabelText('Monthly cap, in US dollars'), { target: { value: '25' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save the cap' }))
  await settled()
  expect(c.setCap).toHaveBeenCalledWith(25)
})

test('a new model for Ask is tried on the eval first; its score and cost are shown, and the Member confirms or cancels (acceptance 8, ASK-23)', async () => {
  const running = settings([row('ask', { model: 'anthropic:claude-sonnet-5-5', evaluated: true, trial: { model: 'openai:gpt-6-luna', localOnly: false, fallback: null, state: 'running', passed: null, total: null, costMicros: 0, message: null } })])
  const scored = settings([row('ask', { model: 'anthropic:claude-sonnet-5-5', evaluated: true, trial: { model: 'openai:gpt-6-luna', localOnly: false, fallback: null, state: 'scored', passed: 19, total: 22, costMicros: 412_345, message: null } })])
  const c = calls({ load: vi.fn().mockResolvedValueOnce(settings()).mockResolvedValueOnce(running).mockResolvedValue(scored) })
  render(<AiModels calls={c} />)
  await settled()
  const ask = screen.getByRole('group', { name: 'Ask model' })
  fireEvent.change(within(ask).getByLabelText('Ask: model, written provider:model'), { target: { value: 'openai:gpt-6-luna' } })
  fireEvent.click(within(ask).getByRole('button', { name: 'Save Ask' }))
  await settled()
  expect(c.save).toHaveBeenCalledWith('ask', { model: 'openai:gpt-6-luna', localOnly: false, fallback: null })
  within(ask).getByText('Trying openai:gpt-6-luna on the made-up family’s questions before it is used. Ask keeps anthropic:claude-sonnet-5-5 until you confirm.')
  fireEvent.click(within(ask).getByRole('button', { name: 'Check again' }))
  await settled()
  within(ask).getByText('openai:gpt-6-luna answered 19 of 22 eval questions right. The eval cost about $0.41.')
  fireEvent.click(within(ask).getByRole('button', { name: 'Use openai:gpt-6-luna for Ask' }))
  await settled()
  expect(c.confirm).toHaveBeenCalledWith('ask')
  fireEvent.click(within(ask).getByRole('button', { name: 'Keep anthropic:claude-sonnet-5-5' }))
  await settled()
  expect(c.cancel).toHaveBeenCalledWith('ask')
})

test('a model that could not be reached is said plainly, and nothing changes (ASK-23)', async () => {
  const failed = settings([row('ask', { evaluated: true, trial: { model: 'ollama:qwen3', localOnly: false, fallback: null, state: 'failed', passed: null, total: null, costMicros: 0, message: 'ollama:qwen3 could not be reached, so it was not scored. Check its key or that it is running, and try again.' } })])
  render(<AiModels calls={calls({ load: vi.fn().mockResolvedValue(failed) })} />)
  await settled()
  const ask = screen.getByRole('group', { name: 'Ask model' })
  within(ask).getByRole('alert')
  within(ask).getByText(/ollama:qwen3 could not be reached, so it was not scored/)
  within(ask).getByRole('button', { name: 'Dismiss' })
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

test('Full Members are told at 80% of the cap and when it is reached, in words, with a way to the settings; below 80%, nothing (ASK-24)', async () => {
  const { unmount } = render(<SpendNotice load={vi.fn().mockResolvedValue(usage(7_000_000))} />)
  await settled()
  expect(screen.queryByRole('group', { name: 'AI spending' })).toBeNull()
  unmount()
  const near = render(<SpendNotice load={vi.fn().mockResolvedValue(usage(8_100_000))} />)
  await settled()
  screen.getByText('AI spending this month is at 81% of the $10.00 cap.')
  near.unmount()
  render(<SpendNotice load={vi.fn().mockResolvedValue(usage(10_000_000))} />)
  await settled()
  screen.getByText('This month’s AI spending cap of $10.00 is reached. Cloud models are not asked until next month or a higher cap; Ask is refused, and local models keep working.')
  screen.getByRole('link', { name: 'Open AI models' })
})
