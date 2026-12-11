import { expect, test } from 'vitest'
import { SETUP_PASSWORD, startFresh, startSignedIn } from '../test-support.ts'
import { questions, runEval } from './eval.ts'
import { evalServer } from './server.ts'
import { loadSynthetic, minorOf } from './synthetic.ts'

// The synthetic Almirah loads only into a fresh server (ASK-26), for the eval and for a demo.

test('it loads into a fresh server: its people sign in, and see its Accounts as the file says', async () => {
  const s = await startFresh()
  const { sessions } = await loadSynthetic(s.app, s.db, SETUP_PASSWORD)
  const names = async (as: string) => {
    const body: { accounts: { name: string }[] } = await (await s.app.request('/api/finance/accounts', sessions[as]!())).json()
    return body.accounts.map((a) => a.name)
  }
  expect(await names('asha')).toContain('Made-up private savings')
  expect(await names('ravi')).not.toContain('Made-up private savings')
  expect(await names('ravi')).toHaveLength(5)
})

test('it refuses a database that already has a Member, and changes nothing there', async () => {
  const s = await startSignedIn()
  await expect(loadSynthetic(s.app, s.db, 'made-up setup words')).rejects.toThrow('This Almirah already has a Member')
  expect(await s.db.selectFrom('person').select('name').execute()).toEqual([{ name: 'Asha Example' }])
})

test('amounts are read as written, rupees and paise with Indian grouping', () => {
  expect(minorOf('2,45,678.91')).toBe(24_567_891)
  expect(minorOf('0.00')).toBe(0)
  expect(() => minorOf('245678.9')).toThrow()
})

test('the eval reaches a local model at the address OLLAMA_URL gives, as the server does (review finding 15)', async () => {
  const asked: string[] = []
  const server = await evalServer({
    ollamaUrl: 'http://127.0.0.1:11999/v1',
    fetch: async (input) => {
      asked.push(input instanceof Request ? input.url : String(input))
      throw new Error('Made-up: no model here.')
    },
  })
  try {
    await server.models.set('ask', { model: 'ollama:made-up', localOnly: false, fallback: null })
    await runEval({ app: server.app, sessions: server.sessions, exact: false }, [questions[0]!])
    expect(asked[0]).toMatch(/^http:\/\/127\.0\.0\.1:11999\/v1\//)
  } finally {
    await server.close()
  }
})
