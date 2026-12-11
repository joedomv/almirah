import { afterAll, beforeAll, expect, test } from 'vitest'
import { questions, runEval, scriptedModel, type Outcome } from './eval.ts'
import { evalServer } from './server.ts'
import { seed } from './synthetic.ts'

// Ask's eval with a scripted model (ASK-26, ASK-27; acceptance 1 and 3): deterministic, so it checks the tools, the loop,
// the number check and privacy on every run. `pnpm eval` runs the same questions against a real model.

const scripted = scriptedModel()
let outcomes: Outcome[] = []
let server: Awaited<ReturnType<typeof evalServer>>

beforeAll(async () => {
  server = await evalServer({ providers: { scripted: scripted.provider } })
  await server.models.set('ask', { model: 'scripted:model', localOnly: false, fallback: null })
  outcomes = await runEval({ app: server.app, sessions: server.sessions, exact: true, asking: scripted.asking })
}, 120_000)
afterAll(() => server.close())

test('the eval carries about 20 questions, the first two the spec names, and several asked by a Viewer who must not see a Private Account (ASK-26, ASK-27)', () => {
  expect(questions.length).toBeGreaterThanOrEqual(18)
  expect(questions[0]!.question).toBe('Is there an anomaly in spend, and which category is driving it?')
  expect(questions[1]!.question).toBe('Why is my credit card bill so high?')
  expect(questions.filter((q) => q.leavesOut?.length).length).toBeGreaterThanOrEqual(4)
})

test.each(questions.map((q) => [q.id, q.question] as const))('question %i, "%s", gets the expected tool calls and an answer whose figures all match (acceptance 1)', (id) => {
  const outcome = outcomes.find((one) => one.id === id)!
  expect(outcome.failures).toEqual([])
  expect(outcome.pass).toBe(true)
})

test('no request to the model during the eval holds a full account number, a card number, a PAN, an email or a Person\'s name (ASK-16, acceptance 3)', () => {
  const sent = scripted.requests.join('\n')
  expect(scripted.requests.length).toBeGreaterThan(questions.length)
  expect(sent).not.toMatch(/\d{9,}/)
  expect(sent).not.toMatch(/[A-Z]{5}\d{4}[A-Z]/)
  expect(sent).not.toMatch(/@/)
  for (const person of seed.people) for (const name of person.name.split(' ')) expect(sent).not.toContain(name)
})

test('a planted leak fails its question: an answer to Ravi naming the Private Account does not pass (ASK-27)', async () => {
  const leaky = { ...questions.find((q) => q.id === 4)!, answer: 'Your net worth is ₹1,39,584.15, without Made-up private savings.' }
  const [outcome] = await runEval({ app: server.app, sessions: server.sessions, exact: true, asking: scripted.asking }, [leaky])
  expect(outcome!.pass).toBe(false)
  expect(outcome!.failures).toContain('The answer or its steps show "Made-up private savings", which this Member must not see.')
})
