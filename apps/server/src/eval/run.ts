import { ALMIRAH } from '../core/secrets/secrets.ts'
import { expectedResults, runEval, scriptedModel } from './eval.ts'
import { evalServer } from './server.ts'

// Ask's eval on demand (ASK-26), never part of `pnpm check`: `pnpm eval <provider:model>` asks each question of the
// synthetic Almirah through Ask's model setting, as a Full Member would set it, and prints pass or fail per question and
// what it cost. `pnpm eval scripted` runs the scripted model the test suite uses, which needs no key and costs nothing.
//
//   ANTHROPIC_API_KEY, OPENAI_API_KEY   the provider's key, stored as the Almirah's own for this throwaway server only
//   OLLAMA_URL                          a local model's address, for `ollama:<model>`
//   EVAL_PRICE_IN, EVAL_PRICE_OUT       US dollars per million input and output tokens, to print the cost

const model = process.argv[2]
if (!model || !/^(scripted|[a-z]+:.+)$/.test(model)) {
  console.error('Usage: pnpm eval <provider:model>   (such as anthropic:claude-sonnet-5-5)\n       pnpm eval scripted')
  process.exit(1)
}

// Tokens as each provider reports them in its reply (Anthropic and OpenAI name them differently).
const tokens = { input: 0, output: 0, requests: 0 }
const counting: typeof fetch = async (input, init) => {
  const res = await fetch(input, init)
  tokens.requests++
  const usage = await res
    .clone()
    .json()
    .then((body: { usage?: Record<string, number> }) => body.usage)
    .catch(() => undefined)
  tokens.input += usage?.input_tokens ?? usage?.prompt_tokens ?? 0
  tokens.output += usage?.output_tokens ?? usage?.completion_tokens ?? 0
  return res
}

const scripted = scriptedModel()
const server = await evalServer({ providers: { scripted: scripted.provider }, fetch: counting, ollamaUrl: process.env.OLLAMA_URL || undefined })
try {
  for (const [secret, value] of [['anthropic-api-key', process.env.ANTHROPIC_API_KEY], ['openai-api-key', process.env.OPENAI_API_KEY]] as const) if (value) await server.secrets.set(secret, ALMIRAH, value)
  await server.models.set('ask', { model: model === 'scripted' ? 'scripted:model' : model, localOnly: false, fallback: null })
  // A real model is judged by what its calls return, against a scripted pass's results (free: no model is called).
  const expected = model === 'scripted' ? undefined : await expectedResults(server, scripted)
  const outcomes = await runEval({ app: server.app, sessions: server.sessions, exact: model === 'scripted', asking: scripted.asking, expected })
  for (const outcome of outcomes) {
    console.log(`${outcome.pass ? 'PASS' : 'FAIL'}  ${String(outcome.id).padStart(2)}  ${outcome.question}`)
    if (!outcome.pass) console.log(`        called: ${outcome.called.join(', ') || 'nothing'}\n        answer: ${outcome.answer}\n        ${outcome.failures.join('\n        ')}`)
  }
  const passed = outcomes.filter((outcome) => outcome.pass).length
  console.log(`\n${passed} of ${outcomes.length} passed with ${model}.`)
  const [priceIn, priceOut] = [Number(process.env.EVAL_PRICE_IN), Number(process.env.EVAL_PRICE_OUT)]
  const requests = model === 'scripted' ? scripted.requests.length : tokens.requests
  const cost = priceIn >= 0 && priceOut >= 0 && process.env.EVAL_PRICE_IN && process.env.EVAL_PRICE_OUT ? `$${((tokens.input * priceIn + tokens.output * priceOut) / 1e6).toFixed(4)}` : 'not worked out (set EVAL_PRICE_IN and EVAL_PRICE_OUT)'
  console.log(`Cost: ${requests} model requests, ${tokens.input} input and ${tokens.output} output tokens; ${model === 'scripted' ? '$0 (no model was called)' : cost}.`)
  process.exitCode = passed === outcomes.length ? 0 : 1
} finally {
  await server.close()
}
