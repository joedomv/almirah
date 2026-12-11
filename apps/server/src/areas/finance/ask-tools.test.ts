import { expect, test } from 'vitest'
import { fakeAsker, jsonInit, startSynthetic, type AskTurn } from '../../test-support.ts'

// Finance's Ask tools after `spending_summary` (ASK-5, ASK-6, ASK-8 to ASK-11), each read on the synthetic Almirah
// (`eval/almirah.json`, today 2026-12-10). Asha is Person A, Ravi Person B, to the model; "How I got this" shows their names.
// Every name and amount is made up.

type Answer = { answer: string; verified: boolean; links: { table: string; id: string; title: string }[]; steps: { tool: string; input: unknown; result: unknown }[]; asVisibleToYou: boolean }

/** Asks `question` as `who`, the model calling `name` with `input` once, then answering `answer`; returns the answer and the call's result. */
async function called(name: string, input: unknown, { who = 'asha', answer = 'Made-up answer.' }: { who?: 'asha' | 'ravi'; answer?: string } = {}) {
  const asker = fakeAsker(({ step }): AskTurn => (step === 1 ? { calls: [{ name, input }] } : { text: answer }))
  const s = await startSynthetic(asker)
  const res = await s.app.request('/api/ask', s.as[who]!(jsonInit('POST', { question: 'A made-up question?' })))
  const body: Answer = await res.json()
  return { body, result: body.steps[0]!.result as Record<string, unknown>, asker, s }
}

test('accounts lists the Accounts in scope with kind, Owner and value today, debts below zero; asked by Ravi, the Private one is left out (ASK-5, ASK-6, ASK-10)', async () => {
  const asha = await called('accounts', { scope: 'almirah' }, { answer: 'The ICICI card stands at -₹26,804.40.' })
  expect(asha.result).toEqual({
    on: '2026-12-10',
    accounts: [
      { name: 'Made-up demat', kind: 'investment', owner: 'Ravi Example', value: '₹1,86,265.20' },
      { name: 'Made-up HDFC savings', kind: 'savings', owner: 'Asha Example', value: '₹2,45,678.91' },
      { name: 'Made-up home overdraft', kind: 'overdraft_loan', owner: 'the Almirah', value: '-₹3,76,543.21' },
      { name: 'Made-up ICICI card', kind: 'credit_card', owner: 'Asha Example', value: '-₹26,804.40' },
      { name: 'Made-up IDFC savings', kind: 'savings', owner: 'Ravi Example', value: '₹1,10,987.65' },
      { name: 'Made-up private savings', kind: 'savings', owner: 'Asha Example', private: true, value: '₹76,543.21' },
    ],
  })
  expect(asha.body).toMatchObject({ verified: true, asVisibleToYou: false })
  expect(asha.asker.requests[1]).toContain('Person B')
  expect(asha.asker.requests.join()).not.toContain('Ravi Example')
  expect(asha.body.links.map((link) => link.title)).toContain('Made-up ICICI card')

  const ravi = await called('accounts', { scope: 'almirah' }, { who: 'ravi', answer: 'You see five Accounts.' })
  expect(JSON.stringify(ravi.result)).not.toContain('private savings')
  expect(ravi.body.answer).toBe('You see five Accounts. As visible to you.')
  // A scope of one Person is the Accounts they own: the Almirah's own are only in the Almirah's scope.
  const own = await called('accounts', { scope: ['Person B'] })
  expect((own.result.accounts as { name: string }[]).map((a) => a.name)).toEqual(['Made-up demat', 'Made-up IDFC savings'])
})
