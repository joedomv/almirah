import type { ModelSetting, Provider } from '../core/ai/models.ts'
import type { Spend } from '../core/ai/spend.ts'
import { expectedResults, questions, runEval, scriptedModel, type Outcome } from './eval.ts'
import { evalServer } from './server.ts'

/** How an eval run from Manage ended (ASK-23): a score and what it cost, a failure in words, or cancelled. */
export type Scored = { passed: number; total: number; costMicros: number } | { failed: string; costMicros: number } | { cancelled: true; costMicros: number }

/**
 * Ask's eval against a model a Full Member chose, before it takes effect (ASK-23): the synthetic Almirah on a throwaway
 * server, so nothing of the family's is sent, asked through this server's own `providers` (its keys and OLLAMA_URL) and
 * counted in its `spend`, under the job `eval`, so the cap holds (ASK-24). `wanted()` is checked before each question:
 * false stops it. A model that cannot answer the first question was not reached, and is not scored.
 */
export async function evalModel({ providers, spend, setting, wanted }: { providers: Readonly<Record<string, Provider>>; spend: Spend; setting: ModelSetting; wanted: () => Promise<boolean> }): Promise<Scored> {
  let costMicros = 0
  const counted: Spend = {
    ...spend,
    hold: async (model, input, output) => {
      const settle = await spend.hold(model, input, output)
      return (
        settle &&
        (async (_job, usage) => {
          const cost = await settle('eval', usage)
          costMicros += cost
          return cost
        })
      )
    },
  }
  const scripted = scriptedModel()
  // The scripted model runs in this process: nothing is sent, so nothing is counted against the cap.
  const server = await evalServer({ providers: { ...providers, scripted: { ...scripted.provider, local: true } }, spend: counted })
  try {
    // The scripted pass that judges a real model's calls asks no model and costs nothing.
    const expected = await expectedResults(server, scripted)
    await server.models.set('ask', setting)
    const outcomes: Outcome[] = []
    for (const question of questions) {
      if (!(await wanted())) return { cancelled: true, costMicros }
      const [outcome] = await runEval({ app: server.app, sessions: server.sessions, exact: false, asking: scripted.asking, expected }, [question])
      if (outcome?.status === 429) return { failed: `This month's spending cap for cloud models is reached, so ${setting.model} was not scored.`, costMicros }
      if (outcome?.status === 503 && outcomes.length === 0) return { failed: `${setting.model} could not be reached, so it was not scored. Check its key or that it is running, and try again.`, costMicros }
      if (outcome) outcomes.push(outcome)
    }
    return { passed: outcomes.filter((outcome) => outcome.pass).length, total: outcomes.length, costMicros }
  } finally {
    await server.close()
  }
}
