import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'

// "What was this for?": CAT-12 to CAT-15, acceptance 4 to 6 of the Categories spec. Every name and amount here is made up.

type World = Awaited<ReturnType<typeof startWithAlerts>>
type As = World['signedIn']

const [upi] = hdfcUpiDebit.fixtures
let references = 100000000500

/** A made-up UPI debit from HDFC savings ending 9914, to `to`, as the alert writes it. */
const paid = ({ amount = '500.00', date = '05-12-26', to = 'AARAV MEHTA' }) => ({
  ...upi!,
  text: upi!.text!.replace('Rs.200.00', `Rs.${amount}`).replace('on 05-12-26', `on ${date}`).replace('no.: 100000000001', `no.: ${references++}`).replace('(RAVI KUMAR)', `(${to})`),
})

/** Asha's HDFC savings, confirmed as hers, from a first ₹150 payment (too small to ask about). Returns its id. */
async function savings(s: World, isPrivate = false) {
  await s.arrives(paid({ amount: '150.00', to: 'SAMPLE FIRST PAYEE' }))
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

/** The Viewer's "what was this for?" items, each with its questions. */
async function questionsOf(s: World, as: As = s.signedIn) {
  const { items } = await s.get<{ items: { id: string; kind: string }[] }>('/api/review', as)
  const asked = items.filter((item) => item.kind === 'finance.payee-question')
  return Promise.all(asked.map(async (item) => ({ id: item.id, ...(await s.get<{ questions: Question[] }>(`/api/finance/review/${item.id}`, as)) })))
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
const answer = (s: World, item: string, payeeId: string, categoryId: string, always: boolean, as: As = s.signedIn) => s.app.request(`/api/finance/review/${item}`, as(json('POST', { payeeId, categoryId, always })))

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
  expect((await answer(s, item!.id, item!.questions[0]!.payee.id, help, true)).status).toBe(200)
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
  expect((await answer(s, item!.id, item!.questions[0]!.payee.id, await categoryId(s, 'Home & Family › Gifts & occasions'), false)).status).toBe(200)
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
