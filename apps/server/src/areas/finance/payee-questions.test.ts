import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'
import { iciciCardPayment } from './parsers/icici-card-payment.ts'
import { capturing } from './proposed.ts'
import { questioned } from './questions.ts'

// "What was this for?": CAT-12 to CAT-15, acceptance 4 to 6 of the Categories spec. Every name and amount here is made up.

type World = Awaited<ReturnType<typeof startWithAlerts>>
type As = World['signedIn']

const [upi] = hdfcUpiDebit.fixtures
let references = 100000000500

/** A made-up UPI debit from HDFC savings ending `account`, to `to`, as the alert writes it. */
const paid = ({ amount = '500.00', date = '05-12-26', to = 'AARAV MEHTA', account = '9914' }) => ({
  ...upi!,
  text: upi!.text!.replace('ending 9914', `ending ${account}`).replace('Rs.200.00', `Rs.${amount}`).replace('on 05-12-26', `on ${date}`).replace('no.: 100000000001', `no.: ${references++}`).replace('(RAVI KUMAR)', `(${to})`),
})

/** Asha's HDFC savings, confirmed as hers, from a first ₹150 payment (too small to ask about). Returns its id. */
async function savings(s: World, isPrivate = false, account = '9914') {
  await s.arrives(paid({ amount: '150.00', to: 'SAMPLE FIRST PAYEE', account }))
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  const id = proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${id}/confirm`, s.signedIn(json('POST', { name: 'Made-up savings', ownerId: s.ashaPerson, private: isPrivate })))
  return id
}

interface Question {
  payee: { id: string; name: string }
  payments: { id: string; date: string; amountMinor: number; currency: string }[]
  likeliest: { id: string; name: string }[]
}

/** The Viewer's "what was this for?" items: each as Notifications lists it (its date and count), and its questions, as opened. */
async function questionsOf(s: World, as: As = s.signedIn) {
  const { items } = await s.get<{ items: { id: string; kind: string }[] }>('/api/review', as)
  const asked = items.filter((item) => item.kind === 'finance.payee-question')
  return Promise.all(
    asked.map(async (item) => ({
      id: item.id,
      ...(await s.get<{ date: string; count: number }>(`/api/finance/review/${item.id}`, as)),
      ...(await s.get<{ questions: Question[] }>(`/api/finance/review/${item.id}/questions`, as)),
    })),
  )
}

test('a UPI payment to a person gets "Uncategorised › People" and one question for its Spender, not for other Members (CAT-12, CAT-13, acceptance 4)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA' }))
  const { transactions } = await s.get<{ transactions: { description: string; category: { name: string } | null }[] }>(`/api/finance/transactions?accountId=${account}`)
  expect(transactions.find((t) => t.description === 'AARAV MEHTA')!.category).toMatchObject({ name: 'Uncategorised › People' })
  const [item, ...more] = await questionsOf(s)
  expect(more).toEqual([])
  expect(item!.questions).toMatchObject([{ payee: { name: 'Aarav Mehta' }, payments: [{ amountMinor: 500_00, currency: 'INR', date: '2026-12-05' }] }])
  expect(item!.questions[0]!.likeliest.length).toBeGreaterThan(0)
  // Ravi sees the Account and the payment, but not the question, nor that there is one (the badge counts Review items).
  expect((await s.get<{ items: unknown[] }>('/api/review', s.asRavi)).items).toEqual([])
  expect((await s.app.request(`/api/finance/review/${item!.id}`, s.asRavi())).status).toBe(404)
})

/** The id of a Category by its name as a Member reads it. */
const categoryId = async (s: World, name: string) => (await s.get<{ categories: { id: string; name: string }[] }>('/api/finance/categories')).categories.find((c) => c.name === name)!.id

/** The Spender's answer to one question of an item. */
const answer = (s: World, item: string, question: Question, categoryId: string, always: boolean, as: As = s.signedIn, paymentIds = question.payments.map((p) => p.id)) =>
  s.app.request(`/api/finance/review/${item}`, as(json('POST', { payeeId: question.payee.id, paymentIds, categoryId, always })))

/** What a payment to `to` was categorised as, by its description. */
const categoriesTo = async (s: World, account: string, to: string) =>
  (await s.get<{ transactions: { description: string; category: { name: string; suggested: boolean } | null }[] }>(`/api/finance/transactions?accountId=${account}`)).transactions.filter((t) => t.description === to).map((t) => t.category?.name ?? null)
    .sort()

test('answering "always for this person" sets their rule: the next payment to them is categorised with no question (CAT-14, acceptance 5)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA' }))
  const [item] = await questionsOf(s)
  const help = await categoryId(s, 'Home & Family › Household help')
  expect((await answer(s, item!.id, item!.questions[0]!, help, true)).status).toBe(200)
  expect(await questionsOf(s)).toEqual([])
  await s.arrives(paid({ to: 'AARAV MEHTA', amount: '700.00', date: '06-12-26' }))
  expect(await questionsOf(s)).toEqual([])
  expect(await categoriesTo(s, account, 'AARAV MEHTA')).toEqual(['Home & Family › Household help', 'Home & Family › Household help'])
})

test('answering "just this payment" sets that payment alone: the next one to them is asked about again (CAT-14)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA' }))
  const [item] = await questionsOf(s)
  expect((await answer(s, item!.id, item!.questions[0]!, await categoryId(s, 'Home & Family › Gifts & occasions'), false)).status).toBe(200)
  expect(await questionsOf(s)).toEqual([])
  await s.arrives(paid({ to: 'AARAV MEHTA', amount: '700.00', date: '06-12-26' }))
  const [again] = await questionsOf(s)
  expect(again!.questions).toMatchObject([{ payee: { name: 'Aarav Mehta' }, payments: [{ amountMinor: 700_00 }] }])
  // What they said before comes first among the answers offered (CAT-13).
  expect(again!.questions[0]!.likeliest[0]).toMatchObject({ name: 'Home & Family › Gifts & occasions' })
  expect(await categoriesTo(s, account, 'AARAV MEHTA')).toEqual(['Home & Family › Gifts & occasions', 'Uncategorised › People'].sort())
})

test('five payments to people in a day show as one Notifications item; one of ₹150 raises none (CAT-15, acceptance 6)', async () => {
  const s = await startWithAlerts()
  await savings(s)
  for (const to of ['AARAV MEHTA', 'DIYA SHARMA', 'KABIR RAO', 'MEERA IYER', 'AARAV MEHTA']) await s.arrives(paid({ to }))
  await s.arrives(paid({ to: 'ROHAN DAS', amount: '150.00' }))
  const [item, ...more] = await questionsOf(s)
  expect(more).toEqual([])
  // One question a person: Aarav's two payments are one question.
  expect(item!.questions.map((q) => [q.payee.name, q.payments.length])).toEqual([
    ['Aarav Mehta', 2],
    ['Diya Sharma', 1],
    ['Kabir Rao', 1],
    ['Meera Iyer', 1],
  ])
  // Notifications lists the item by its date and count alone; the questions are read when it is opened (review finding 10).
  expect(item).toMatchObject({ date: '2026-12-05', count: 5 })
  expect(await s.get(`/api/finance/review/${item!.id}`)).not.toHaveProperty('questions')
  // Answering the first person leaves the same item, asking about the others (review finding 11).
  expect((await answer(s, item!.id, item!.questions[0]!, await categoryId(s, 'Home & Family › Household help'), false)).status).toBe(200)
  const [after, ...others] = await questionsOf(s)
  expect(others).toEqual([])
  expect(after).toMatchObject({ id: item!.id, count: 3 })
  expect(after!.questions.map((q) => q.payee.name)).toEqual(['Diya Sharma', 'Kabir Rao', 'Meera Iyer'])
})

test('a person paid again on a later day, while their question is open, is still one question; a new person that day is a new item (CAT-15)', async () => {
  const s = await startWithAlerts()
  await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '05-12-26' }))
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '06-12-26', amount: '650.00' }))
  await s.arrives(paid({ to: 'DIYA SHARMA', date: '06-12-26' }))
  const items = await questionsOf(s)
  expect(items.map((item) => item.questions.map((q) => [q.payee.name, q.payments.map((p) => p.date)]))).toEqual([
    [['Aarav Mehta', ['2026-12-05', '2026-12-06']]],
    [['Diya Sharma', ['2026-12-06']]],
  ])
})

test('a payment to a person that turns out to be a Transfer is no longer asked about (CAT-6, CAT-13)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA', amount: '28,750.40', date: '21-11-26' }))
  expect(await questionsOf(s)).toHaveLength(1)
  // The card's alert of the same payment arrives: its Account is confirmed, and the two are paired by the rule (TXN-18).
  await s.arrives(iciciCardPayment.fixtures[0]!)
  const card = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')).proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${card}/confirm`, s.signedIn(json('POST', { name: 'Made-up card', ownerId: s.ashaPerson, private: false })))
  expect(await questionsOf(s)).toEqual([])
  // Asha unlinks it: a payment to a person again, back in People, and asked about (review finding 7).
  const { transactions } = await s.get<{ transactions: { description: string; transfer: { id: string } | null }[] }>(`/api/finance/transactions?accountId=${account}`)
  const transfer = transactions.find((t) => t.description === 'AARAV MEHTA')!.transfer!
  expect((await s.app.request(`/api/finance/transfers/${transfer.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect(await categoriesTo(s, account, 'AARAV MEHTA')).toEqual(['Uncategorised › People'])
  expect((await questionsOf(s)).flatMap((i) => i.questions.map((q) => q.payee.name))).toEqual(['Aarav Mehta'])
})

test("a payment that pays a Bill's Cycle is not asked about, nor one a Member links to a Cycle (CAT-13, CAT-24, CAT-26)", async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '05-12-26' }))
  const [item] = await questionsOf(s)
  const payeeId = item!.questions[0]!.payee.id
  const bill = async (fields: Record<string, unknown>) => {
    const res = await s.app.request('/api/finance/bills', s.signedIn(json('POST', { accountId: account, every: 'month', fixed: true, ...fields })))
    expect(res.status).toBe(201)
  }
  await bill({ name: 'Made-up tuition', payeeId, expectedMinor: 700_00, dueOn: '2026-12-20' })
  // The payment of the tuition's Cycle asks nothing.
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '20-12-26', amount: '700.00' }))
  expect((await questionsOf(s)).flatMap((i) => i.questions.flatMap((q) => q.payments.map((p) => p.date)))).toEqual(['2026-12-05'])
  // The first, linked by Asha to another Bill's Cycle, is no longer asked about.
  await bill({ name: 'Made-up gift fund', expectedMinor: 500_00, dueOn: '2026-12-05' })
  const { bills } = await s.get<{ bills: { name: string; cycles: { id: string }[] }[] }>('/api/finance/bills')
  const december = bills.find((b) => b.name === 'Made-up gift fund')!.cycles[0]!
  const linked = await s.app.request(`/api/finance/cycles/${december.id}`, s.signedIn(json('PATCH', { status: 'paid', transactionId: item!.questions[0]!.payments[0]!.id })))
  expect(linked.status).toBe(200)
  expect(await questionsOf(s)).toEqual([])
})

test("another Member's Category stands: the question goes within the hour, and an answer that comes after it changes nothing (TXN-14)", async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '05-12-26' }))
  await s.arrives(paid({ to: 'DIYA SHARMA', date: '06-12-26' }))
  const [aarav, diya] = await questionsOf(s)
  const tuition = await categoryId(s, 'Education › Tuition & coaching')
  /** Ravi sees the shared Account and sets a payment's Category himself. */
  const ravisCategory = async (item: typeof aarav) => expect((await s.app.request(`/api/finance/transactions/${item!.questions[0]!.payments[0]!.id}`, s.asRavi(json('PATCH', { categoryId: tuition })))).status).toBe(200)
  await ravisCategory(aarav)
  // Asha's question is hers: Ravi's write cannot touch it. It goes when the hourly job runs as her.
  expect(await questionsOf(s)).toHaveLength(2)
  await s.hourly()
  expect((await questionsOf(s)).map((i) => i.id)).toEqual([diya!.id])
  // Asha's answer to Diya's, after Ravi set it: Ravi's Category stays, and the question goes.
  await ravisCategory(diya)
  expect((await answer(s, diya!.id, diya!.questions[0]!, await categoryId(s, 'Home & Family › Gifts & occasions'), true)).status).toBe(409)
  expect(await questionsOf(s)).toEqual([])
  expect((await categoriesTo(s, account, 'DIYA SHARMA')).concat(await categoriesTo(s, account, 'AARAV MEHTA'))).toEqual(['Education › Tuition & coaching', 'Education › Tuition & coaching'])
})

test('the question follows the Spender: made Ravi, it goes from Asha at once and is asked of Ravi within the hour (CAT-13, TXN-17)', async () => {
  const s = await startWithAlerts()
  // The Almirah's savings: a payment from Asha's inbox is Asha's to explain (TXN-17).
  await s.arrives(paid({ amount: '150.00', to: 'SAMPLE FIRST PAYEE' }))
  const account = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')).proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${account}/confirm`, s.signedIn(json('POST', { name: 'Made-up joint savings', ownerId: null, private: false })))
  await s.arrives(paid({ to: 'AARAV MEHTA' }))
  const [item] = await questionsOf(s)
  expect(await questionsOf(s, s.asRavi)).toEqual([])
  const spent = await s.app.request(`/api/finance/transactions/${item!.questions[0]!.payments[0]!.id}`, s.signedIn(json('PATCH', { spenderId: s.raviPerson })))
  expect(spent.status).toBe(200)
  expect(await questionsOf(s)).toEqual([])
  expect(await questionsOf(s, s.asRavi)).toEqual([])
  await s.hourly()
  expect((await questionsOf(s, s.asRavi)).map((i) => i.questions.map((q) => q.payee.name))).toEqual([['Aarav Mehta']])
  expect(await questionsOf(s)).toEqual([])
})

test('a plain name the bank does not mark as a person (unknown) is asked about as a person is, and stays Uncategorised meanwhile (CAT-3, CAT-13)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  // A made-up debit that is no UPI payment, so nothing says whether "NISHA VERMA" is a person or a shop.
  const asha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  const fields = { ...upi!.fields, upi: undefined, vpa: undefined, description: 'NISHA VERMA', amountMinor: 900_00, reference: String(references++) }
  await asha.insert('capture', { id: 'made-up-capture-unknown', kind: 'finance.alert.made-up', person_id: s.ashaPerson, private: 1, source: 'gmail', raw_text: 'Made-up alert', fields: JSON.stringify(fields) })
  await asha.transaction((write: any) => capturing.route({ id: 'made-up-capture-unknown', kind: 'finance.alert.made-up', personId: s.ashaPerson, fields }, write))
  // As the fetch job ends its batch (CAT-13).
  await asha.transaction((write: any) => questioned(write, '2026-12-06'))
  expect(await categoriesTo(s, account, 'NISHA VERMA')).toEqual([null])
  expect((await questionsOf(s)).map((i) => i.questions.map((q) => q.payee.name))).toEqual([['Nisha Verma']])
})

test('a question takes an answer, not Dismiss: it would only be asked again (CAT-13)', async () => {
  const s = await startWithAlerts()
  await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA' }))
  const [item] = await questionsOf(s)
  expect((await s.app.request(`/api/review/${item!.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(409)
  expect((await questionsOf(s)).map((i) => i.id)).toEqual([item!.id])
})

test('only payments of the last 90 days are asked about: older ones stay in People (CAT-15)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  // The clock says 6 December 2026: 7 September is 90 days back, 8 September 89.
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '07-09-26' }))
  await s.arrives(paid({ to: 'DIYA SHARMA', date: '08-09-26' }))
  expect((await questionsOf(s)).flatMap((i) => i.questions.map((q) => q.payee.name))).toEqual(['Diya Sharma'])
  expect(await categoriesTo(s, account, 'AARAV MEHTA')).toEqual(['Uncategorised › People'])
})

test('an answer covers exactly the payments it was shown: one that arrived while it was open is still asked about; one it does not ask about is refused (review finding 3)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '05-12-26' }))
  const [shown] = await questionsOf(s)
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '06-12-26', amount: '650.00' }))
  const gifts = await categoryId(s, 'Home & Family › Gifts & occasions')
  const question = shown!.questions[0]!
  expect((await answer(s, shown!.id, question, gifts, false, s.signedIn, [question.payments[0]!.id, 'made-up-other-payment'])).status).toBe(409)
  expect(await categoriesTo(s, account, 'AARAV MEHTA')).toEqual(['Uncategorised › People', 'Uncategorised › People'])
  expect((await answer(s, shown!.id, question, gifts, false)).status).toBe(200)
  expect((await questionsOf(s)).flatMap((i) => i.questions.flatMap((q) => q.payments.map((p) => p.amountMinor)))).toEqual([650_00])
})

test('an answer that comes after a payment it was shown was merged into another is refused, and changes nothing (review finding 3)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '05-12-26' }))
  const first = (await questionsOf(s))[0]!.questions[0]!.payments[0]!.id
  // The same payment, read with no reference, proposes Account 9915; Asha says that Account is her savings, so it moves in
  // as a suspected duplicate of the first, and is asked about meanwhile.
  const asha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  const fields = { ...upi!.fields, identifier: { type: 'account' as const, value: '9915' }, description: 'AARAV MEHTA', amountMinor: 500_00, reference: null }
  await asha.insert('capture', { id: 'made-up-capture-again', kind: 'finance.alert.made-up', person_id: s.ashaPerson, private: 1, source: 'gmail', raw_text: 'Made-up alert', fields: JSON.stringify(fields) })
  await asha.transaction((write: any) => capturing.route({ id: 'made-up-capture-again', kind: 'finance.alert.made-up', personId: s.ashaPerson, fields }, write))
  const proposal = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')).proposed[0]!.id
  expect((await s.app.request(`/api/finance/accounts/${proposal}/confirm`, s.signedIn(json('POST', { accountId: account })))).status).toBe(200)
  const shown = (await questionsOf(s)).flatMap((item) => item.questions.map((question) => ({ item: item.id, question }))).find(({ question }) => !question.payments.some((p) => p.id === first))!
  expect(shown).toBeDefined()
  // Asha says the moved payment is the first: it is merged into it, which keeps its Capture.
  const { items } = await s.get<{ items: { id: string; kind: string }[] }>('/api/review')
  const duplicate = items.find((item) => item.kind === 'finance.duplicate')!
  expect((await s.app.request(`/api/finance/review/${duplicate.id}`, s.signedIn(json('POST', { transactionId: first })))).status).toBe(200)
  // The answer, as it was shown, names a payment that is no more.
  expect((await answer(s, shown.item, shown.question, await categoryId(s, 'Education › Tuition & coaching'), true)).status).toBe(409)
  expect(await categoriesTo(s, account, 'AARAV MEHTA')).toEqual(['Uncategorised › People'])
  const { payees } = await s.get<{ payees: { name: string; rule: unknown }[] }>('/api/finance/payees')
  expect(payees.filter((payee) => payee.name === 'Aarav Mehta').every((payee) => payee.rule === null)).toBe(true)
})

test('a Payee the merchant list named, which a Full Member says is a person, waits in People and is asked about (CAT-3, CAT-12, review finding 6)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'SWIGGY BANGALORE', amount: '450.00' }))
  const { transactions } = await s.get<{ transactions: { description: string; payee: { id: string } }[] }>(`/api/finance/transactions?accountId=${account}`)
  const payee = transactions.find((t) => t.description === 'SWIGGY BANGALORE')!.payee
  expect((await s.app.request(`/api/finance/payees/${payee.id}`, s.signedIn(json('PATCH', { kind: 'person' })))).status).toBe(200)
  expect(await categoriesTo(s, account, 'SWIGGY BANGALORE')).toEqual(['Uncategorised › People'])
  expect((await questionsOf(s)).flatMap((i) => i.questions.map((q) => q.payee.name))).toEqual(['Swiggy'])
})

test("what a Member said of people on a Private Account does not rank the answers offered for a shared one (CAT-13, review finding 1)", async () => {
  const s = await startWithAlerts()
  await savings(s, true, '9915')
  await savings(s, false, '9914')
  await s.arrives(paid({ to: 'DIYA SHARMA', account: '9915' }))
  const [hers] = await questionsOf(s)
  expect((await answer(s, hers!.id, hers!.questions[0]!, await categoryId(s, 'Education › Tuition & coaching'), false)).status).toBe(200)
  await s.arrives(paid({ to: 'KABIR RAO', account: '9914' }))
  const [shared] = await questionsOf(s)
  expect(shared!.questions[0]!.likeliest.map((c) => c.name)).toEqual(['Home & Family › Household help', 'Home & Family › Gifts & occasions', 'Bills & Utilities › Rent', 'Education › Tuition & coaching'])
  // On the Private side, it comes first.
  await s.arrives(paid({ to: 'MEERA IYER', account: '9915', date: '06-12-26' }))
  const meera = (await questionsOf(s)).flatMap((i) => i.questions).find((q) => q.payee.name === 'Meera Iyer')!
  expect(meera.likeliest[0]!.name).toBe('Education › Tuition & coaching')
})

test("\"always for this person\" leaves a payment of theirs that paid a Bill's Cycle as it was, at once and at the hourly catch-up (CAT-9, review finding 4)", async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '05-12-26' }))
  const [item] = await questionsOf(s)
  const payeeId = item!.questions[0]!.payee.id
  expect((await s.app.request('/api/finance/bills', s.signedIn(json('POST', { accountId: account, every: 'month', fixed: true, name: 'Made-up tuition', payeeId, expectedMinor: 700_00, dueOn: '2026-12-20' })))).status).toBe(201)
  await s.arrives(paid({ to: 'AARAV MEHTA', date: '20-12-26', amount: '700.00' }))
  const [again] = await questionsOf(s)
  expect((await answer(s, again!.id, again!.questions[0]!, await categoryId(s, 'Home & Family › Gifts & occasions'), true)).status).toBe(200)
  const byAmount = async () => {
    const { transactions } = await s.get<{ transactions: { description: string; amountMinor: number; category: { name: string } | null }[] }>(`/api/finance/transactions?accountId=${account}`)
    return Object.fromEntries(transactions.filter((t) => t.description === 'AARAV MEHTA').map((t) => [t.amountMinor, t.category?.name]))
  }
  expect(await byAmount()).toEqual({ 50000: 'Home & Family › Gifts & occasions', 70000: 'Uncategorised › People' })
  await s.hourly()
  expect(await byAmount()).toEqual({ 50000: 'Home & Family › Gifts & occasions', 70000: 'Uncategorised › People' })
})

/**
 * The Almirah's savings, and a payment from it, read from Ravi's inbox, to a name that may be a person's (no UPI marker, so
 * unknown, and Uncategorised): Ravi is its Spender and is asked.
 */
async function ravisPayment(s: World) {
  await s.arrives(paid({ amount: '150.00', to: 'SAMPLE FIRST PAYEE' }))
  const proposal = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')).proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${proposal}/confirm`, s.signedIn(json('POST', { name: 'Made-up joint savings', ownerId: null, private: false })))
  const ravi = s.visibility.scoped<any>({ personId: s.raviPerson, role: 'full', guardianOf: [] })
  const fields = { ...upi!.fields, upi: undefined, vpa: undefined, description: 'NISHA VERMA', amountMinor: 500_00, reference: String(references++) }
  await ravi.insert('capture', { id: 'made-up-capture-ravi', kind: 'finance.alert.made-up', person_id: s.raviPerson, private: 1, source: 'gmail', raw_text: 'Made-up alert', fields: JSON.stringify(fields) })
  await ravi.transaction(async (write: any) => {
    await capturing.route({ id: 'made-up-capture-ravi', kind: 'finance.alert.made-up', personId: s.raviPerson, fields }, write)
    await questioned(write, '2026-12-06')
  })
  const [item] = await questionsOf(s, s.asRavi)
  return { item: item!, payment: item!.questions[0]!.payments[0]!.id }
}

/** An Account of Asha's own, Private. */
async function ashasPrivate(s: World) {
  const res = await s.app.request('/api/finance/accounts', s.signedIn(json('POST', { name: 'Made-up own savings', kind: 'savings', ownerId: s.ashaPerson, currency: 'INR', private: true })))
  return ((await res.json()) as { id: string }).id
}

test("a payment Asha links as a Transfer into her Private Account is not asked about, and Ravi, who cannot see that, can neither answer nor leave a Category marked on it (CAT-6, review finding 2)", async () => {
  const s = await startWithAlerts()
  const { item, payment } = await ravisPayment(s)
  const own = await ashasPrivate(s)
  const credit = 'made-up-private-credit'
  await s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] }).insert('transaction', { id: credit, account_id: own, on_date: '2026-12-05', amount_minor: 500_00, currency: 'INR', direction: 'credit', status: 'provisional' })
  expect((await s.app.request('/api/finance/transfers', s.signedIn(json('POST', { debitId: payment, creditId: credit })))).status).toBe(201)
  const tuition = await categoryId(s, 'Education › Tuition & coaching')
  expect((await answer(s, item.id, item.questions[0]!, tuition, true, s.asRavi)).status).toBe(409)
  expect(await questionsOf(s, s.asRavi)).toEqual([])
  // His own edit of it is taken, as before, but no Category is written on a Transfer's leg, nor marked as a Member's.
  expect((await s.app.request(`/api/finance/transactions/${payment}`, s.asRavi(json('PATCH', { categoryId: tuition })))).status).toBe(200)
  const t = await s.db.selectFrom('transaction' as any).select(['category_id', 'member_set'] as any).where('id' as any, '=', payment).executeTakeFirstOrThrow() as { category_id: string | null; member_set: string }
  expect(t.category_id).toBeNull()
  expect(JSON.parse(t.member_set)).not.toContain('category_id')
})

test("Asha cannot mark a Cycle of her Private Bill paid by a payment Ravi sees: the Bill and its payment are seen by the same Members, so Ravi's question cannot tell him of the Bill (ADR 0014, review finding 2)", async () => {
  const s = await startWithAlerts()
  const { payment } = await ravisPayment(s)
  const own = await ashasPrivate(s)
  expect((await s.app.request('/api/finance/bills', s.signedIn(json('POST', { accountId: own, every: 'month', fixed: true, name: 'Made-up music lessons', expectedMinor: 500_00, dueOn: '2026-12-05' })))).status).toBe(201)
  const { bills } = await s.get<{ bills: { cycles: { id: string }[] }[] }>('/api/finance/bills')
  expect((await s.app.request(`/api/finance/cycles/${bills[0]!.cycles[0]!.id}`, s.signedIn(json('PATCH', { status: 'paid', transactionId: payment })))).status).toBe(400)
  expect((await questionsOf(s, s.asRavi)).flatMap((i) => i.questions.map((q) => q.payee.name))).toEqual(['Nisha Verma'])
})
