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

test('list_transactions lists the Transactions matching its filters, largest first when asked, up to its limit; a Private Account\'s are only for who sees it (ASK-5, ASK-9)', async () => {
  const november = { scope: 'almirah', from: '2026-11-01', to: '2026-11-30' }
  const { result, body } = await called('list_transactions', { ...november, category: 'Shopping › Online shopping', order: 'largest' }, { answer: 'The largest was ₹18,765.40 on 2026-11-18.' })
  expect(result).toEqual({
    from: '2026-11-01',
    to: '2026-11-30',
    matched: 3,
    rows: [
      { date: '2026-11-18', direction: 'debit', amount: '₹18,765.40', account: 'Made-up HDFC savings', payee: 'MADE-UP BAZAAR', category: 'Shopping › Online shopping', spender: 'Asha Example' },
      { date: '2026-11-22', direction: 'debit', amount: '₹9,876.15', account: 'Made-up HDFC savings', payee: 'MADE-UP GADGETS', category: 'Shopping › Online shopping', spender: 'Asha Example' },
      { date: '2026-11-15', direction: 'debit', amount: '₹2,015.35', account: 'Made-up HDFC savings', payee: 'MADE-UP BAZAAR', category: 'Shopping › Online shopping', spender: 'Asha Example' },
    ],
  })
  expect(body).toMatchObject({ verified: true })
  expect(body.links.filter((link) => link.table === 'transaction')).toHaveLength(3)

  // A group names all its Categories; a person Payee is named by its stand-in; a limit cuts the list and says how many more.
  const helper = await called('list_transactions', { ...november, scope: ['Person B'], payee: 'Payee A', category: 'Home & Family' })
  expect(helper.result).toMatchObject({ matched: 1, rows: [{ date: '2026-11-01', amount: '₹6,000.75', payee: 'MADE-UP HELPER', category: 'Home & Family › Household help' }] })
  const limited = await called('list_transactions', { ...november, limit: 2 })
  expect(limited.result).toMatchObject({ rows: [{}, {}], notListed: 'and 11 more' })

  // Asha sees her Private clinic visit; Ravi gets nothing of it, and his answer says "as visible to you".
  const clinic = { ...november, payee: 'MADE-UP CLINIC' }
  expect((await called('list_transactions', clinic)).result).toMatchObject({ matched: 1 })
  const ravi = await called('list_transactions', clinic, { who: 'ravi', answer: 'There were none.' })
  expect(ravi.result).toEqual({ from: '2026-11-01', to: '2026-11-30', matched: 0, rows: [] })
  expect(ravi.body.answer).toBe('There were none. As visible to you.')

  // ASK-8: a bad filter is an error the model can correct.
  expect((await called('list_transactions', { ...november, order: 'random' })).result).toEqual({ error: 'order must be newest or largest.' })
  expect((await called('list_transactions', { ...november, limit: 500 })).result).toEqual({ error: 'limit must be a whole number from 1 to 50.' })
})

test('bills lists the Bills in scope and their Cycles in a period, each Cycle\'s status worked out for today; a status narrows it (ASK-5, CAT-25)', async () => {
  const { result, body } = await called('bills', { scope: 'almirah' }, { answer: 'The ICICI card Cycle of ₹26,804.40 due on 2026-12-08 is overdue.' })
  expect(result).toEqual({
    from: '2026-09-11',
    to: '2027-02-08',
    bills: [
      { name: 'Made-up clinic visits', kind: 'payee', account: 'Made-up private savings', payee: 'MADE-UP CLINIC', every: 'month', expected: '₹3,210.98', fixed: true, cycles: [{ dueOn: '2026-12-04', expected: '₹3,210.98', status: 'paid' }, { dueOn: '2027-01-04', expected: '₹3,210.98', status: 'upcoming' }] },
      { name: 'Made-up electricity', kind: 'payee', account: 'Made-up HDFC savings', payee: 'MADE-UP POWER', every: 'month', expected: '₹2,150.00', cycles: [{ dueOn: '2026-11-08', expected: '₹2,150.00', status: 'paid' }, { dueOn: '2026-12-08', expected: '₹2,150.00', status: 'paid' }, { dueOn: '2027-01-08', expected: '₹2,150.00', status: 'upcoming' }] },
      {
        name: 'Made-up ICICI card',
        kind: 'card',
        account: 'Made-up ICICI card',
        every: 'month',
        expected: '₹0.00',
        cycles: [
          { dueOn: '2026-10-08', expected: '₹2,252.75', status: 'paid' },
          { dueOn: '2026-11-08', expected: '₹2,179.30', status: 'paid' },
          { dueOn: '2026-12-08', expected: '₹26,804.40', status: 'overdue' },
          { dueOn: '2027-01-08', expected: '₹0.00', status: 'upcoming' },
        ],
      },
      { name: 'Made-up overdraft interest', kind: 'interest', account: 'Made-up home overdraft', every: 'month', expected: '₹2,651.24', cycles: [{ dueOn: '2026-11-30', expected: '₹2,651.24', status: 'paid' }, { dueOn: '2026-12-31', expected: '₹2,651.24', status: 'upcoming' }] },
    ],
  })
  expect(body).toMatchObject({ verified: true })
  expect(body.links.map((link) => link.table)).toEqual(['bill', 'bill', 'bill', 'bill'])

  const overdue = await called('bills', { scope: 'almirah', status: 'overdue' })
  expect(overdue.result).toMatchObject({ bills: [{ name: 'Made-up ICICI card', cycles: [{ dueOn: '2026-12-08', status: 'overdue' }] }] })
  const ravi = await called('bills', { scope: 'almirah', from: '2026-12-01', to: '2026-12-31' }, { who: 'ravi', answer: 'Three Bills.' })
  expect((ravi.result.bills as { name: string }[]).map((bill) => bill.name)).toEqual(['Made-up electricity', 'Made-up ICICI card', 'Made-up overdraft interest'])
  expect(ravi.body.answer).toBe('Three Bills. As visible to you.')
  expect((await called('bills', { scope: 'almirah', status: 'late' })).result).toEqual({ error: 'status must be one of: upcoming, due, overdue, paid, skipped.' })
})
