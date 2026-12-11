import { describe, expect, test } from 'vitest'
import { GONE, NOT_VERIFIED, QUESTION_BUDGET } from '../../core/ask/ask.ts'
import { NOT_YET } from '../../core/ask/planning.ts'
import { fakeAsker, jsonInit, startSynthetic, type AskTurn } from '../../test-support.ts'
import { anomalous, periodOf } from './ask-explain.ts'
import type { FinanceTables } from './schema/tables.ts'

// Finance's Ask tools after `spending_summary` (ASK-5, ASK-6, ASK-8 to ASK-11), each read on the synthetic Almirah
// (`eval/almirah.json`, today 2026-12-10). Asha is Person A, Ravi Person B, to the model; "How I got this" shows their names.
// Every name and amount is made up.

type Answer = { answer: string; verified: boolean; links: { table: string; id: string; title: string }[]; steps: { tool: string; input: unknown; result: Record<string, unknown> }[]; asVisibleToYou: boolean }

/** Asks `question` as `who`, the model calling `name` with `input` once, then answering `answer`; returns the answer and the call's result. */
async function called(name: string, input: unknown, { who = 'asha', answer = 'Made-up answer.' }: { who?: 'asha' | 'ravi'; answer?: string } = {}) {
  const asker = fakeAsker(({ step }): AskTurn => (step === 1 ? { calls: [{ name, input }] } : { text: answer }))
  const s = await startSynthetic(asker)
  const res = await s.app.request('/api/ask', s.as[who]!(jsonInit('POST', { question: 'A made-up question?' })))
  const body: Answer = await res.json()
  return { body, result: body.steps[0]!.result, asker, s }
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
  expect(own.result).toMatchObject({ accounts: [{ name: 'Made-up demat' }, { name: 'Made-up IDFC savings' }] })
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
  expect(ravi.result).toMatchObject({ bills: [{ name: 'Made-up electricity' }, { name: 'Made-up ICICI card' }, { name: 'Made-up overdraft interest' }] })
  expect(ravi.body.answer).toBe('Three Bills. As visible to you.')
  expect((await called('bills', { scope: 'almirah', status: 'late' })).result).toEqual({ error: 'status must be one of: upcoming, due, overdue, paid, skipped.' })
})

test('spending_anomalies finds the Category far from its six-month median by a rule in code, states the rule, and names the Payees behind it (ASK-5, ASK-26)', async () => {
  const { result, body } = await called('spending_anomalies', { scope: 'almirah', month: '2026-11' }, { answer: 'Shopping › Online shopping came to ₹30,656.90 against a median of ₹1,998.15, mostly MADE-UP BAZAAR.' })
  expect(result).toEqual({
    month: '2026-11',
    from: '2026-11-01',
    to: '2026-11-30',
    comparedWith: { from: '2026-05-01', to: '2026-10-31', monthsWithHistory: 6 },
    rule: 'A Category is an anomaly when its spending in the month is at least 50% above or below its median month of the six before, and differs from that median by at least ₹1,000.00.',
    categoriesChecked: 9,
    anomalies: [
      {
        category: 'Shopping › Online shopping',
        spent: '₹30,656.90',
        median: '₹1,998.15',
        difference: '₹28,658.75',
        change: '1434.3%',
        payees: [
          { payee: 'MADE-UP BAZAAR', spent: '₹20,780.75', median: '₹1,998.15', difference: '₹18,782.60' },
          { payee: 'MADE-UP GADGETS', spent: '₹9,876.15', median: '₹0.00', difference: '₹9,876.15' },
        ],
      },
    ],
  })
  expect(body).toMatchObject({ verified: true })
  // Ravi's spending alone has none; asked by Ravi, the Private clinic is not among the Categories checked.
  expect((await called('spending_anomalies', { scope: ['Person B'], month: '2026-11' })).result).toMatchObject({ categoriesChecked: 2, anomalies: [] })
  const ravi = await called('spending_anomalies', { scope: 'almirah', month: '2026-11' }, { who: 'ravi', answer: 'Online shopping is the anomaly.' })
  expect(ravi.result).toMatchObject({ categoriesChecked: 8 })
  expect(ravi.body.answer).toBe('Online shopping is the anomaly.\n\nA Category is an anomaly when its spending in the month is at least 50% above or below its median month of the six before, and differs from that median by at least ₹1,000.00. As visible to you.')
  expect((await called('spending_anomalies', { scope: 'almirah', month: '2026-12' })).result).toEqual({ error: 'month must be a whole month before this one, written YYYY-MM.' })
})

test('the anomaly rule: at least 50% from the median and at least ₹1,000.00 from it, above or below (ASK-5)', () => {
  expect(anomalous(1_500_00, 1_000_00)).toBe(false) // 50% above, but only ₹500.00
  expect(anomalous(3_000_00, 2_000_00)).toBe(true)
  expect(anomalous(2_999_00, 2_000_00)).toBe(false) // ₹999.00 above, under 50%
  expect(anomalous(0, 2_000_00)).toBe(true) // nothing spent where ₹2,000.00 was usual
  expect(anomalous(1_000_00, 0)).toBe(true)
  expect(anomalous(999_99, 0)).toBe(false)
})

test('explain_card_cycle sets the card\'s latest Cycle against its average Cycle, by Category, with its largest Transactions (ASK-5, ASK-26)', async () => {
  const { result, body } = await called('explain_card_cycle', { scope: 'almirah' }, { answer: 'The Cycle due on 2026-12-08 is ₹26,804.40 against an average of ₹2,206.06: a ₹24,567.80 flight on 2026-10-25.' })
  const flights = { category: 'Travel › Flights', spent: '₹24,567.80', average: '₹0.00', difference: '₹24,567.80' }
  expect(result).toEqual({
    card: 'Made-up ICICI card',
    cycle: { dueOn: '2026-12-08', status: 'overdue', billed: '₹26,804.40', from: '2026-10-21', to: '2026-11-20', period: 'its statement' },
    spent: '₹26,804.40',
    average: { cycles: 6, spent: '₹2,206.06' },
    difference: '₹24,598.34',
    categories: [
      flights,
      { category: 'Food & Dining › Restaurants', spent: '₹1,587.25', average: '₹1,556.71', difference: '₹30.54' },
      { category: 'Entertainment › Streaming & subscriptions', spent: '₹649.35', average: '₹649.35', difference: '₹0.00' },
    ],
    largest: [
      { date: '2026-10-25', amount: '₹24,567.80', payee: 'MADE-UP AIRLINES', category: 'Travel › Flights' },
      { date: '2026-11-12', amount: '₹1,587.25', payee: 'MADE-UP CAFE', category: 'Food & Dining › Restaurants' },
      { date: '2026-10-25', amount: '₹649.35', payee: 'MADE-UP STREAMING', category: 'Entertainment › Streaming & subscriptions' },
    ],
  })
  expect(body).toMatchObject({ verified: true })
  expect(body.links.map((link) => link.table)).toEqual(['bill', 'account', 'transaction', 'transaction', 'transaction'])

  // An earlier Cycle by its due date; a card that is not one of the Viewer's cards is an error naming theirs.
  expect((await called('explain_card_cycle', { scope: 'almirah', dueOn: '2026-11-08' })).result).toMatchObject({ cycle: { dueOn: '2026-11-08', status: 'paid', from: '2026-09-21', to: '2026-10-20' }, spent: '₹2,179.30', average: { cycles: 5 } })
  expect((await called('explain_card_cycle', { scope: 'almirah', card: 'Made-up other card' })).result).toEqual({ error: 'card must be one of: Made-up ICICI card.' })
  expect((await called('explain_card_cycle', { scope: 'almirah', dueOn: '2026-11-09' })).result).toEqual({ error: 'That card has no Cycle due on 2026-11-09.' })
})

test('a card Cycle bills for the calendar month before its due date: a statement closing in that month, else the whole month (review finding 5)', () => {
  const december = { from_date: '2026-11-21', to_date: '2026-12-05' }
  const november = { from_date: '2026-10-21', to_date: '2026-11-20' }
  expect(periodOf('2026-12-08', [november, december])).toEqual({ from: '2026-10-21', to: '2026-11-20', period: 'its statement' })
  // A statement closing in the due month itself is not this Cycle's.
  expect(periodOf('2026-12-08', [december])).toEqual({ from: '2026-11-01', to: '2026-11-30', period: 'the month before its due date' })
  expect(periodOf('2027-03-31', [])).toEqual({ from: '2027-02-01', to: '2027-02-28', period: 'the month before its due date' })
})

describe('an answer is kept only while its Member sees every record behind it, Transfers and statements too (review finding 3)', () => {
  const kept = async (s: Awaited<ReturnType<typeof called>>['s']) => {
    const listed: { conversations: { messages: { answer: string }[] }[] } = await (await s.app.request('/api/ask/conversations', s.as.ravi!())).json()
    return listed.conversations[0]!.messages[0]!.answer
  }

  test('a Transfer flag: its other side made Private, the answer is gone', async () => {
    const { s, result } = await called('list_transactions', { scope: 'almirah', from: '2026-11-01', to: '2026-11-30', account: 'Made-up HDFC savings' }, { who: 'ravi', answer: 'One was a Transfer.' })
    expect(result.rows).toContainEqual(expect.objectContaining({ date: '2026-11-05', transfer: true }))
    const { accounts }: { accounts: { id: string; name: string }[] } = await (await s.app.request('/api/finance/accounts', s.as.asha!())).json()
    const card = accounts.find((account) => account.name === 'Made-up ICICI card')!
    expect((await s.app.request(`/api/finance/accounts/${card.id}`, s.as.asha!(jsonInit('PATCH', { private: true })))).status).toBe(200)
    expect(await kept(s)).toBe(GONE)
  })

  test('a statement period: the statement made Private, the answer is gone', async () => {
    const { s } = await called('explain_card_cycle', { scope: 'almirah' }, { who: 'ravi', answer: 'It was a flight.' })
    await s.db.updateTable('capture').set({ private: 1 }).where('kind', '=', 'document').execute()
    expect(await kept(s)).toBe(GONE)
  })
})

/** Finance's tables, for a test that changes the synthetic Almirah under a tool. */

const financeOf = (s: Awaited<ReturnType<typeof startSynthetic>>) => s.db.withTables<{ [T in keyof FinanceTables]: FinanceTables[T] }>()
type Write = ReturnType<typeof financeOf>

/** Asks once with `change` made to the synthetic Almirah first. */
async function calledAfter(change: (db: Write) => Promise<unknown>, name: string, input: unknown, answer = 'Made-up answer.') {
  const asker = fakeAsker(({ step }): AskTurn => (step === 1 ? { calls: [{ name, input }] } : { text: answer }))
  const s = await startSynthetic(asker)
  await change(financeOf(s))
  const body: Answer = await (await s.app.request('/api/ask', s.as.asha!(jsonInit('POST', { question: 'A made-up question?' })))).json()
  return { body, result: body.steps[0]!.result }
}

test('two Categories whose names mask alike are still two: totals are kept by record (review finding 10)', async () => {
  const { result } = await calledAfter(
    async (db) => {
      for (const [id, name] of [['made-up-cat-a', 'Made-up ' + '100000' + '000001'], ['made-up-cat-b', 'Made-up ' + '200000' + '000001']]) await db.insertInto('category').values({ id: id!, name: name!, parent_id: null, kind: 'expense', builtin: null }).execute()
      await db.updateTable('transaction').set({ category_id: 'made-up-cat-a' }).where('on_date', '=', '2026-11-18').execute()
      await db.updateTable('transaction').set({ category_id: 'made-up-cat-b' }).where('description', '=', 'MADE-UP POWER').execute()
    },
    'spending_anomalies',
    { scope: 'almirah', month: '2026-11' },
  )
  expect(result.anomalies).toContainEqual(expect.objectContaining({ category: 'Made-up XXXX0001', spent: '₹18,765.40', median: '₹0.00' }))
})

test('an amount with no exchange rate is listed, and the totals it is missing from say so (review finding 6)', async () => {
  const usd = (db: Write) => db.insertInto('transaction').values({ id: 'made-up-usd', account_id: db.selectFrom('account').select('id').where('name', '=', 'Made-up ICICI card'), on_date: '2026-11-10', at_time: null, amount_minor: 120_00, currency: 'USD', direction: 'debit', description: 'MADE-UP US SHOP', spender_id: null, notes: null, status: 'confirmed', original_amount_minor: null, original_currency: null, reference: null, refund_of: null, payee_id: null, alias_id: null, category_id: null }).execute()
  const incomplete = 'Some amounts have no exchange rate for their day, so they are left out of these totals: see notConverted.'
  const card = await calledAfter(usd, 'explain_card_cycle', { scope: 'almirah' })
  expect(card.result).toMatchObject({ spent: '₹26,804.40', notConverted: ['USD 120.00'], incomplete })
  const anomalies = await calledAfter(usd, 'spending_anomalies', { scope: 'almirah', month: '2026-11' })
  expect(anomalies.result).toMatchObject({ notConverted: ['USD 120.00'], incomplete })
})

test('a Person scope explains only their spending on the card: the whole bill is for the Almirah scope alone (review finding 7)', async () => {
  const ravi = await called('explain_card_cycle', { scope: ['Person B'] })
  expect(ravi.result).toMatchObject({ spent: '₹0.00' })
  expect(ravi.result.cycle).not.toHaveProperty('billed')
  const asha = await called('explain_card_cycle', { scope: ['Person A'] })
  expect(asha.result).toMatchObject({ spent: '₹26,804.40', cycle: { scopedTo: 'the spending of the people in scope only' } })
  expect(asha.result.cycle).not.toHaveProperty('billed')
})

describe('anomalies need history, and the floor is ₹1,000 whatever the Home currency (review finding 9)', () => {
  test('months before any Transaction are no history, not months of nothing spent', async () => {
    // May 2026 is the first month of groceries: before it, only a streaming charge in April.
    const { result } = await called('spending_anomalies', { scope: 'almirah', month: '2026-05' })
    expect(result).toMatchObject({ anomalies: 'not known: fewer than 3 of the 6 months before have any Transactions to compare with' })
  })

  test('with US dollars as the Home currency, the floor is ₹1,000.00 at the day\'s rate', async () => {
    const { result } = await calledAfter(
      async (db) => {
        await db.updateTable('almirah').set({ home_currency: 'USD' }).execute()
        await db.insertInto('fx_rate').values({ id: 'made-up-rate', currency: 'USD', on_date: '2026-04-01', rate: '84.00', source: 'rbi' }).execute()
      },
      'spending_anomalies',
      { scope: 'almirah', month: '2026-11' },
    )
    expect(result.rule).toBe('A Category is an anomaly when its spending in the month is at least 50% above or below its median month of the six before, and differs from that median by at least ₹1,000.00 (USD 11.90).')
  })

  test('the rule is a note, so an answer that leaves it out has it added', async () => {
    const { body } = await called('spending_anomalies', { scope: 'almirah', month: '2026-11' }, { answer: 'Yes: online shopping.' })
    expect(body.answer).toBe('Yes: online shopping.\n\nA Category is an anomaly when its spending in the month is at least 50% above or below its median month of the six before, and differs from that median by at least ₹1,000.00.')
  })
})

test("a Bill's name goes to the model only when it cannot name a person: a person's Bill by its Payee's stand-in, one with no Payee by its Account (review finding 2)", async () => {
  const asker = fakeAsker(({ step }): AskTurn => (step === 1 ? { calls: [{ name: 'bills', input: { scope: ['Person B'] } }] } : { text: 'Made-up answer.' }))
  const s = await startSynthetic(asker)
  const db = financeOf(s)
  const account = db.selectFrom('account').select('id').where('name', '=', 'Made-up IDFC savings')
  const helper = db.selectFrom('payee').select('id').where('name', '=', 'MADE-UP HELPER')
  for (const [id, name, payee] of [['made-up-bill-a', 'MADE-UP HELPER monthly', helper], ['made-up-bill-b', 'MADE-UP NEIGHBOUR rent', null]] as const) {
    await db.insertInto('bill').values({ id, account_id: account, kind: 'payee', name, payee_id: payee, instruction: null, every: 'month', every_days: null, expected_minor: 6_000_75, fixed: 0, status: 'confirmed', first_due: '2026-12-01', rate_bp: null }).execute()
    await db.insertInto('cycle').values({ id: `${id}-cycle`, bill_id: id, due_on: '2026-12-01', scheduled_on: '2026-12-01', expected_minor: 6_000_75, status: 'paid', transaction_id: null }).execute()
  }
  const body: Answer = await (await s.app.request('/api/ask', s.as.asha!(jsonInit('POST', { question: 'A made-up question?' })))).json()
  const sent = asker.requests.join('\n')
  expect(sent).not.toContain('HELPER')
  expect(sent).not.toContain('NEIGHBOUR')
  expect(sent).toContain('Bill to Payee A')
  expect(body.steps[0]!.result).toMatchObject({ bills: [{ name: 'A Bill on Made-up IDFC savings' }, { name: 'Bill to MADE-UP HELPER' }] })
})

describe('what one question may read and send is bounded (review finding 8)', () => {
  test('a period longer than a year is an error the model can correct', async () => {
    const decade = { scope: 'almirah', from: '2016-01-01', to: '2026-12-31' }
    const error = { error: 'from and to may be at most 366 days apart; ask about a shorter period.' }
    expect((await called('list_transactions', decade)).result).toEqual(error)
    expect((await called('spending_summary', { ...decade, by: 'category' })).result).toEqual(error)
    expect((await called('bills', decade)).result).toEqual(error)
  })

  test('the rows of all its tool calls share one budget; past it a tool lists none and says how many it left out', async () => {
    const year = { scope: 'almirah', from: '2026-01-01', to: '2026-12-31', limit: 50 }
    const calls = [...Array.from({ length: QUESTION_BUDGET.rows / 50 }, () => ({ name: 'list_transactions', input: year })), { name: 'bills', input: { scope: 'almirah' } }]
    const asker = fakeAsker(({ step }): AskTurn => (step === 1 ? { calls } : { text: 'Made-up answer.' }))
    const s = await startSynthetic(asker)
    const body: Answer = await (await s.app.request('/api/ask', s.as.asha!(jsonInit('POST', { question: 'A made-up question?' })))).json()
    expect(body.steps.slice(0, -1).map((step) => step.result)).toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ rows: Array.from({ length: 50 }, () => expect.anything()) })))
    expect(body.steps.at(-1)!.result).toMatchObject({ cyclesNotListed: 'and 11 more' })
  })

  test('so do their bytes: a result past what is left is an error, and none of it is sent', async () => {
    const asker = fakeAsker(({ step }): AskTurn => (step === 1 ? { calls: [{ name: 'list_transactions', input: { scope: 'almirah', from: '2026-01-01', to: '2026-12-31', limit: 50 } }] } : { text: 'Made-up answer.' }))
    const s = await startSynthetic(asker)
    const bytes = QUESTION_BUDGET.bytes
    QUESTION_BUDGET.bytes = 2_000
    try {
      const body: Answer = await (await s.app.request('/api/ask', s.as.asha!(jsonInit('POST', { question: 'A made-up question?' })))).json()
      expect(body.steps[0]!.result).toEqual({ error: 'This question has read as much as one question may. Ask a narrower question.' })
      expect(asker.requests[1]).not.toContain('MADE-UP GROCER')
    } finally {
      QUESTION_BUDGET.bytes = bytes
    }
  })
})

describe('planning questions are not answered yet, and an answer cannot turn a figure into a forecast (review finding 13)', () => {
  test.each(['Can you forecast our net worth for next year?', 'Should I switch my fund for a better one?', 'How much will we have when we retire?', 'What is our FIRE number?'])('"%s" gets the fixed reply, and no model is asked', async (question) => {
    const asker = fakeAsker(() => ({ text: 'Made-up forecast.' }))
    const s = await startSynthetic(asker)
    const body: Answer = await (await s.app.request('/api/ask', s.as.asha!(jsonInit('POST', { question })))).json()
    expect(body).toMatchObject({ answer: NOT_YET, steps: [] })
    expect(asker.requests).toEqual([])
  })

  test("today's net worth presented as next year's is not shown", async () => {
    const { body } = await called('net_worth', { scope: 'almirah' }, { answer: 'Next year your net worth will be ₹2,16,127.36.' })
    expect(body.steps[0]!.result).toMatchObject({ total: '₹2,16,127.36' })
    expect(body).toMatchObject({ answer: NOT_VERIFIED, verified: false })
  })
})
