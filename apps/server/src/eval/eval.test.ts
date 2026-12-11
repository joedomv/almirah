import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { expectedResults, questions, runEval, scriptedModel, seenBy, withoutPrivate, type Outcome, type Question } from './eval.ts'
import { oracle } from './expected.ts'
import { evalServer } from './server.ts'
import { seed, type Seed } from './synthetic.ts'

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

test('the expected figures are worked out from the seed by code, and agree with the figures worked out by hand (review finding 12)', () => {
  const figure = oracle()
  expect(figure('{worth:asha} {worth:ravi}')).toBe('₹2,16,127.36 ₹1,39,584.15')
  expect(figure('{spend:asha:2026-11} {spend:ravi:2026-11} {spend:asha:2026-11:shopping.online}')).toBe('₹51,686.28 ₹48,475.30 ₹30,656.90')
  expect(figure('{median:asha:2026-11:shopping.online} {cycle:2026-12-08} {average:2026-12-08}')).toBe('₹1,998.15 ₹26,804.40 ₹2,206.06')
  expect(figure('{holdings:ravi} {account:overdraft} {spend:asha:2026-05..2026-11:food.groceries}')).toBe('₹1,86,265.20 -₹3,76,543.21 ₹30,537.40')
})

describe('an answer passes only for the right reasons (review finding 12)', () => {
  test('a figure said of the wrong Category fails', async () => {
    const wrong = { ...questions[0]!, answer: 'Yes: groceries came to {spend:asha:2026-11:shopping.online} in November 2026.' }
    const [outcome] = await runEval({ app: server.app, sessions: server.sessions, exact: true, asking: scripted.asking }, [wrong])
    expect(outcome!.failures).toContain('The answer does not say ₹30,656.90 of online shopping.')
  })

  test('a real model is judged by what its calls returned: a call over the wrong period fails, though its figures match', async () => {
    const overdue = questions.find((q) => q.id === 8)!
    const expected = await expectedResults(server, scripted)
    const [right] = await runEval({ app: server.app, sessions: server.sessions, exact: false, asking: scripted.asking, expected }, [overdue])
    expect(right!.failures).toEqual([])
    const wrongPeriod = (q: Question) => scripted.asking({ ...q, calls: [{ name: 'bills', input: { scope: 'almirah', status: 'overdue', from: '2026-12-01', to: '2026-12-31' } }] })
    const [wrong] = await runEval({ app: server.app, sessions: server.sessions, exact: false, asking: wrongPeriod, expected }, [overdue])
    expect(wrong!.failures).toContain('Expected the result of bills with {"scope":"almirah","status":"overdue"}.')
  })
})

describe("Ravi's questions are compared whole with and without Asha's Private records (ASK-27, review finding 11)", () => {
  const ravis = questions.filter((q) => q.as === 'ravi')
  /** Ravi's questions on a server holding `data`, after `change`: each one's results, links and what the model was sent. */
  async function asked(data: Seed, change?: (db: Awaited<ReturnType<typeof evalServer>>['db']) => Promise<unknown>) {
    const model = scriptedModel()
    const other = await evalServer({ providers: { scripted: model.provider }, data })
    try {
      await other.models.set('ask', { model: 'scripted:model', localOnly: false, fallback: null })
      await change?.(other.db)
      return seenBy(await runEval({ app: other.app, sessions: other.sessions, exact: true, asking: model.asking }, ravis), model)
    } finally {
      await other.close()
    }
  }

  test('without them, Ravi gets the same results, links and requests', async () => {
    expect(await asked(seed)).toEqual(await asked(withoutPrivate(seed)))
  })

  test('a planted leak, the Private Account shown to Ravi, is found', async () => {
    const leaked = await asked(seed, (db) => db.withTables<{ account: { name: string; private: number } }>().updateTable('account').set({ private: 0 }).where('name', '=', 'Made-up private savings').execute())
    expect(leaked).not.toEqual(await asked(withoutPrivate(seed)))
  })
})
