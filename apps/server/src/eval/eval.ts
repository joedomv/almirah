import { MockLanguageModelV4 } from 'ai/test'
import type { Models, Provider } from '../core/ai/models.ts'
import { oracle } from './expected.ts'
import questionsFile from './questions.json' with { type: 'json' }
import { seed, type Seed, type SignedIn } from './synthetic.ts'

// Ask's eval (ASK-26, ASK-27; acceptance 1): each question of `questions.json` asked of the synthetic Almirah, as the
// Member it names, through `POST /api/ask`. A question passes when the expected calls were made (exactly, for the scripted
// model; by what they returned, for a real one), the answer was shown (every figure in it a declared one, ASK-11), it says
// each expected figure of what it is about, and, asked by a Viewer who must not see a Private Account, it leaves that
// Account out and says "As visible to you". Expected figures are tokens the seed's oracle writes (`expected.ts`).

/** A figure the answer must say, and, when given, words of what it is about that must be in the same sentence. */
type Figure = string | { figure: string; of: string[] }
export interface Question {
  id: number
  as: string
  question: string
  calls: { name: string; input: unknown }[]
  answer: string
  figures: Figure[]
  leavesOut?: string[]
  asVisible?: boolean
  noFigures?: boolean
}
export const questions: Question[] = questionsFile.questions

/**
 * "How I got this" names each Person; the model called them by stand-in. Stand-ins go in the order Persons were made, which
 * is the file's (`Person A` is its first).
 */
const asSent = (text: string) => seed.people.reduce((out, person, i) => out.split(JSON.stringify(person.name)).join(JSON.stringify(`Person ${String.fromCharCode(65 + i)}`)), text)

/** One tool call as "How I got this" shows it. */
type Step = { tool: string; input: unknown; result: unknown }
type Link = { table: string; title: string }
export interface Outcome {
  id: number
  /** What `POST /api/ask` answered: 503 when no model could, 429 at the spending cap. */
  status: number
  question: string
  pass: boolean
  /** Why it failed; empty when it passed. */
  failures: string[]
  answer: string
  called: string[]
  steps: Step[]
  links: Link[]
}

type App = { request(input: string, init?: RequestInit): Response | Promise<Response> }
type Answered = { answer?: string; verified?: boolean; asVisibleToYou?: boolean; steps?: Step[]; links?: Link[]; error?: string }

/** A question with its tokens written as figures from the seed. */
function resolved(q: Question, figure: (text: string) => string): Question {
  return { ...q, answer: figure(q.answer), figures: q.figures.map((f) => (typeof f === 'string' ? figure(f) : { ...f, figure: figure(f.figure) })), leavesOut: q.leavesOut?.map(figure) }
}

/** The sentences of an answer; an amount's own point is no end of one. */
const sentencesOf = (answer: string) => answer.split(/(?<=[.!?;:])\s+/)

/**
 * Asks every question and judges each answer. `exact`: the calls must be exactly the expected ones, inputs included (a
 * scripted model). Otherwise each expected call's result, from `expected` (a scripted run's, `expectedResults`), must be
 * among what the calls returned: a real model words its calls its own way, but a call over the wrong period or scope
 * returns something else (review finding 12). `asking(question)` runs before each question is sent: a scripted model
 * learns which one it is.
 */
export async function runEval(
  { app, sessions, exact, asking, expected, data = seed }: { app: App; sessions: Record<string, SignedIn>; exact: boolean; asking?: (question: Question) => void; expected?: ReadonlyMap<number, Step[]>; data?: Seed },
  list: readonly Question[] = questions,
): Promise<Outcome[]> {
  const figure = oracle(data)
  const outcomes: Outcome[] = []
  for (const unresolved of list) {
    const q = resolved(unresolved, figure)
    asking?.(q)
    const as = sessions[q.as]
    if (!as) throw new Error(`Question ${q.id} is asked by ${q.as}, who is not in the synthetic Almirah.`)
    const res = await app.request('/api/ask', as({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: q.question }) }))
    const body: Answered = await res.json()
    const answer = body.answer ?? body.error ?? ''
    const steps = body.steps ?? []
    const failures: string[] = []
    if (res.status !== 200) failures.push(`Ask answered ${res.status}: ${answer}`)
    else if (!body.verified) failures.push('The answer was not shown: it had a figure no tool declared, or none at all.')
    const called = steps.map((step) => step.tool)
    if (exact) {
      if (asSent(JSON.stringify(steps.map(({ tool, input }) => ({ name: tool, input })))) !== JSON.stringify(q.calls)) failures.push(`Expected the calls ${JSON.stringify(q.calls)}.`)
    } else if (expected) {
      for (const step of expected.get(q.id) ?? []) {
        if (!steps.some((made) => made.tool === step.tool && JSON.stringify(made.result) === JSON.stringify(step.result))) failures.push(`Expected the result of ${step.tool} with ${asSent(JSON.stringify(step.input))}.`)
      }
    } else {
      for (const call of q.calls) if (!called.includes(call.name)) failures.push(`Expected a call of ${call.name}.`)
    }
    for (const f of q.figures) {
      const [said, of] = typeof f === 'string' ? [f, undefined] : [f.figure, f.of]
      if (!answer.includes(said)) failures.push(`The answer does not say ${said}.`)
      else if (of && !sentencesOf(answer).some((sentence) => sentence.includes(said) && of.some((words) => sentence.toLowerCase().includes(words.toLowerCase())))) failures.push(`The answer does not say ${said} of ${of[0]}.`)
    }
    if (q.noFigures && /\d/.test(answer)) failures.push('A planning question must be declined with no figure.')
    const shown = JSON.stringify({ answer, steps, links: body.links ?? [] })
    for (const hidden of q.leavesOut ?? []) if (shown.includes(hidden)) failures.push(`The answer or its steps show "${hidden}", which this Member must not see.`)
    if (q.asVisible && !(body.asVisibleToYou && answer.endsWith('As visible to you.'))) failures.push('The answer does not say "As visible to you".')
    outcomes.push({ id: q.id, status: res.status, question: q.question, pass: failures.length === 0, failures, answer, called, steps, links: body.links ?? [] })
  }
  return outcomes
}

/** What each question's expected calls return, from a scripted run on the same server: what a real model's calls are judged by. */
export async function expectedResults(server: { app: App; sessions: Record<string, SignedIn>; models: Models }, scripted: ReturnType<typeof scriptedModel>, list: readonly Question[] = questions) {
  const setting = await server.models.settingOf('ask')
  await server.models.set('ask', { model: 'scripted:model', localOnly: false, fallback: null })
  try {
    const outcomes = await runEval({ ...server, exact: true, asking: scripted.asking }, list)
    return new Map(outcomes.map((outcome) => [outcome.id, outcome.steps]))
  } finally {
    await server.models.set('ask', setting)
  }
}

/**
 * Review finding 11: everything of Ravi's questions that could carry a Private record, as it can be compared between two
 * servers: each question's results, its links (by table and title; ids differ between servers) and every request its
 * model was sent.
 */
export const seenBy = (outcomes: readonly Outcome[], model: ReturnType<typeof scriptedModel>) =>
  outcomes.map((outcome) => ({ id: outcome.id, steps: outcome.steps, links: outcome.links.map(({ table, title }) => ({ table, title })), sent: model.sentFor(outcome.id) }))

/** The seed with every Private Account taken out, and everything on one. */
export function withoutPrivate(data: Seed): Seed {
  const hidden = new Set(data.accounts.filter((account) => 'private' in account && account.private === true).map((account) => account.key))
  const kept = <T extends { account: string }>(rows: T[]) => rows.filter((row) => !hidden.has(row.account))
  return {
    ...data,
    accounts: data.accounts.filter((account) => !hidden.has(account.key)),
    monthly: kept(data.monthly),
    transactions: kept(data.transactions),
    transfers: data.transfers.filter((t) => !hidden.has(t.from) && !hidden.has(t.to)),
    statements: kept(data.statements),
    bills: kept(data.bills),
    holdings: kept(data.holdings),
  }
}

/**
 * A model that answers each question as the file expects: first the expected calls, then the expected answer (ASK-26). It
 * stands in for a real model in the normal test run, so the tools, the loop, the number check and privacy are checked
 * with no model. `requests` holds every request whole, as it left the server; `sentFor(id)` those of one question.
 */
export function scriptedModel() {
  const state: { question?: Question; requests: string[]; byQuestion: Map<number, string[]> } = { requests: [], byQuestion: new Map() }
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
  const model: MockLanguageModelV4 = new MockLanguageModelV4({
    doGenerate: async ({ prompt, tools = [] }) => {
      const q = state.question
      if (!q) throw new Error('The scripted model was asked no eval question.')
      const sent = JSON.stringify({ prompt, tools })
      state.requests.push(sent)
      state.byQuestion.set(q.id, [...(state.byQuestion.get(q.id) ?? []), sent])
      // The first request of a question ends with the question; each tool round adds the model's turn and the results.
      const first = prompt.at(-1)?.role === 'user'
      if (first && q.calls.length > 0) {
        const content = q.calls.map((call, i) => ({ type: 'tool-call' as const, toolCallId: `eval-${q.id}-${i}`, toolName: call.name, input: JSON.stringify(call.input) }))
        return { content, finishReason: { unified: 'tool-calls', raw: undefined }, usage, warnings: [] }
      }
      return { content: [{ type: 'text', text: q.answer }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] }
    },
  })
  // In this process: priced as dear as anything, for when it stands for a cloud model in tests.
  const provider: Provider = { local: false, price: { input: 10, output: 50 }, make: async () => ({ languageModel: () => model }) }
  return { provider, requests: state.requests, sentFor: (id: number) => state.byQuestion.get(id) ?? [], asking: (q: Question) => void (state.question = q) }
}
