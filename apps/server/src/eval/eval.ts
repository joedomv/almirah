import { MockLanguageModelV4 } from 'ai/test'
import type { Provider } from '../core/ai/models.ts'
import questionsFile from './questions.json' with { type: 'json' }
import { seed, type SignedIn } from './synthetic.ts'

// Ask's eval (ASK-26, ASK-27; acceptance 1): each question of `questions.json` asked of the synthetic Almirah, as the
// Member it names, through `POST /api/ask`. A question passes when the expected tools were called, the answer was shown
// (every figure in it a declared one, ASK-11), it holds the expected figures, and, asked by a Viewer who must not see a
// Private Account, it leaves that Account out and says "As visible to you".

export interface Question {
  id: number
  as: string
  question: string
  calls: { name: string; input: unknown }[]
  answer: string
  figures: string[]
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

export interface Outcome {
  id: number
  question: string
  pass: boolean
  /** Why it failed; empty when it passed. */
  failures: string[]
  answer: string
  called: string[]
}

type App = { request(input: string, init?: RequestInit): Response | Promise<Response> }
type Answered = { answer?: string; verified?: boolean; asVisibleToYou?: boolean; steps?: { tool: string; input: unknown }[]; links?: { title: string }[]; error?: string }

/**
 * Asks every question and judges each answer. `exact`: the calls must be exactly the expected ones, inputs included (a
 * scripted model); otherwise each expected tool must be among those called (a real model words its calls its own way).
 * `asking(question)` runs before each question is sent: a scripted model learns which one it is.
 */
export async function runEval({ app, sessions, exact, asking }: { app: App; sessions: Record<string, SignedIn>; exact: boolean; asking?: (question: Question) => void }, list: readonly Question[] = questions): Promise<Outcome[]> {
  const outcomes: Outcome[] = []
  for (const q of list) {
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
    } else {
      for (const call of q.calls) if (!called.includes(call.name)) failures.push(`Expected a call of ${call.name}.`)
    }
    for (const figure of q.figures) if (!answer.includes(figure)) failures.push(`The answer does not say ${figure}.`)
    if (q.noFigures && /\d/.test(answer)) failures.push('A planning question must be declined with no figure.')
    const shown = JSON.stringify({ answer, steps, links: body.links ?? [] })
    for (const hidden of q.leavesOut ?? []) if (shown.includes(hidden)) failures.push(`The answer or its steps show "${hidden}", which this Member must not see.`)
    if (q.asVisible && !(body.asVisibleToYou && answer.endsWith('As visible to you.'))) failures.push('The answer does not say "As visible to you".')
    outcomes.push({ id: q.id, question: q.question, pass: failures.length === 0, failures, answer, called })
  }
  return outcomes
}

/**
 * A model that answers each question as the file expects: first the expected calls, then the expected answer (ASK-26). It
 * stands in for a real model in the normal test run, so the tools, the loop, the number check and privacy are checked
 * with no model. `requests` holds every request whole, as it left the server.
 */
export function scriptedModel() {
  const state: { question?: Question; requests: string[] } = { requests: [] }
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
  const model: MockLanguageModelV4 = new MockLanguageModelV4({
    doGenerate: async ({ prompt, tools = [] }) => {
      state.requests.push(JSON.stringify({ prompt, tools }))
      const q = state.question
      if (!q) throw new Error('The scripted model was asked no eval question.')
      // The first request of a question ends with the question; each tool round adds the model's turn and the results.
      const first = prompt.at(-1)?.role === 'user'
      if (first && q.calls.length > 0) {
        const content = q.calls.map((call, i) => ({ type: 'tool-call' as const, toolCallId: `eval-${q.id}-${i}`, toolName: call.name, input: JSON.stringify(call.input) }))
        return { content, finishReason: { unified: 'tool-calls', raw: undefined }, usage, warnings: [] }
      }
      return { content: [{ type: 'text', text: q.answer }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] }
    },
  })
  const provider: Provider = { local: false, make: async () => ({ languageModel: () => model }) }
  return { provider, requests: state.requests, asking: (q: Question) => void (state.question = q) }
}
