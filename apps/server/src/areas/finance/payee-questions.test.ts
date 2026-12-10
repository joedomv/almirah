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
