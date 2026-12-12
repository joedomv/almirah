import type { Evaluate, Tried } from '../core/ai/settings.ts'
import type { Spend } from '../core/ai/spend.ts'
import { expectedResults, questions, runEval, scriptedModel } from './eval.ts'
import { evalServer } from './server.ts'

/**
 * Ask's eval against one model a Full Member chose, with no fallback, before it takes effect (ASK-23; review finding 8):
 * the synthetic Almirah on a throwaway server, so nothing of the family's is sent, asked through this server's own
 * `providers` (its keys and OLLAMA_URL). Its calls are counted in this server's `spend` as the job `eval`, under the cap and
 * within `allowanceMicros` (review finding 9), and every attempt obeys Ask's real setting as it stands then (review finding
 * 6). `wanted()` is checked before each question: false stops it. A model that answered nothing was not reached.
 */
export const evalModel: Evaluate = async ({ providers, spend, setting, allowanceMicros, wanted, alsoLocalOnly }) => {
  let costMicros = 0
  let committed = 0
  let answers = 0
  const counted: Spend = {
    ...spend,
    hold: async (_job, model, input, output, own) => {
      const held = await spend.hold('eval', model, input, output, own)
      if ('refused' in held) return held
      // Its own allowance: a call whose worst case would pass it is not sent.
      if (committed + held.worst > allowanceMicros) {
        await held.settle('unbilled')
        return { refused: 'allowance' }
      }
      committed += held.worst
      return {
        worst: held.worst,
        settle: async (outcome) => {
          const cost = await held.settle(outcome)
          committed += cost - held.worst
          costMicros += cost
          return cost
        },
      }
    },
  }
  const scripted = scriptedModel()
  const result = (more: Partial<Tried> & { stopped?: boolean } = {}) => ({ model: setting.model, answered: answers > 0, passed: 0, total: 0, costMicros, ...more })
  // The scripted model runs in this process: nothing is sent, so nothing is counted against the cap.
  const server = await evalServer({ providers: { ...providers, scripted: { ...scripted.provider, local: true } }, spend: counted, alsoLocalOnly, answered: (model) => void (model === setting.model && answers++) })
  try {
    // The scripted pass that judges a real model's calls asks no model and costs nothing.
    const expected = await expectedResults(server, scripted)
    await server.models.set('ask', setting)
    let passed = 0
    let total = 0
    for (const question of questions) {
      if (!(await wanted())) return result({ stopped: true, passed, total })
      const [outcome] = await runEval({ app: server.app, sessions: server.sessions, exact: false, asking: scripted.asking, expected }, [question])
      // The cap, the allowance or a price stopped it: said as Ask said it, never scored as a miss (review finding 11).
      if (outcome?.status === 429) return result({ passed, total, failed: outcome.answer })
      total++
      if (outcome?.pass) passed++
      if (total === 1 && answers === 0 && question.calls.length > 0) return result({ failed: 'It could not be reached, so it was not scored. Check its key or that it is running, and try again.' })
    }
    return answers === 0 ? result({ failed: 'It answered nothing, so it was not scored.' }) : result({ passed, total })
  } finally {
    await server.close()
  }
}
