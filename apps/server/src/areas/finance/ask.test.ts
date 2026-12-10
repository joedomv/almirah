import { expect, test } from 'vitest'
import { fakeAsker, jsonInit as json, startWithAlerts, type AskTurn } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'

// Ask with one tool, `spending_summary` (ASK-1 to ASK-4, ASK-6 to ASK-19; acceptance 2 to 6 and 10). Every name and amount is made up.

type World = Awaited<ReturnType<typeof startWithAlerts>>

interface Answer {
  conversationId: string
  answer: string
  verified: boolean
  links: { table: string; id: string; title: string }[]
  steps: { tool: string; input: unknown; result: unknown }[]
  asVisibleToYou: boolean
}

const [upi] = hdfcUpiDebit.fixtures

/** A made-up UPI debit from HDFC savings ending 9914, to `to`, as the alert writes it. */
const paid = ({ amount = '200.00', date = '05-12-26', reference = '100000000001', to = 'RAVI KUMAR' }) => ({
  ...upi!,
  text: upi!.text!.replace('Rs.200.00', `Rs.${amount}`).replace('on 05-12-26', `on ${date}`).replace('no.: 100000000001', `no.: ${reference}`).replace('(RAVI KUMAR)', `(${to})`),
})

/**
 * Asha's HDFC savings, confirmed as hers (Private when asked), with ₹200 to Ravi Kumar (a person), ₹500 to Swiggy and ₹300
 * to Zomato in December 2026. Returns the Account's id.
 */
async function december(s: World, isPrivate = false) {
  await s.arrives(upi!)
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  const id = proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${id}/confirm`, s.signedIn(json('POST', { name: 'Made-up savings', ownerId: s.ashaPerson, private: isPrivate })))
  await s.arrives(paid({ to: 'SWIGGY BANGALORE', amount: '500.00', reference: '100000000601' }))
  await s.arrives(paid({ to: 'ZOMATO LTD', amount: '300.00', reference: '100000000602' }))
  return id
}

const decemberByCategory = { scope: 'almirah', from: '2026-12-01', to: '2026-12-31', by: 'category' }

/** A model that sums December by Category, then answers `answer`. */
const summingThen = (answer: string) => ({ step }: { step: number }): AskTurn => (step === 1 ? { calls: [{ name: 'spending_summary', input: decemberByCategory }] } : { text: answer })

const ask = async (s: World, question: string, as = s.signedIn, more: Record<string, unknown> = {}) => {
  const res = await s.app.request('/api/ask', as(json('POST', { question, ...more })))
  return { status: res.status, body: (await res.json()) as Answer }
}

test('a Member asks a spending question; the tool sums it in code, the answer links the Account it used, and "How I got this" shows the call (ASK-1, ASK-6, ASK-11 to ASK-13)', async () => {
  const asker = fakeAsker(summingThen('Food delivery came to ₹800.00 of the ₹1,000.00 you spent in December 2026.'))
  const s = await startWithAlerts({ asker })
  const account = await december(s)
  const { status, body } = await ask(s, 'What did we spend on food in December?')
  expect(status).toBe(200)
  expect(body).toMatchObject({ answer: 'Food delivery came to ₹800.00 of the ₹1,000.00 you spent in December 2026.', verified: true })
  expect(body.links).toEqual([{ table: 'account', id: account, title: 'Made-up savings', path: `/manage/account?id=${account}` }])
  expect(body.steps).toEqual([
    {
      tool: 'spending_summary',
      input: decemberByCategory,
      result: expect.objectContaining({
        currency: 'INR',
        total: '1000.00',
        groups: [
          { name: 'Food & Dining › Food delivery', amount: '800.00' },
          { name: 'Uncategorised › People', amount: '200.00' },
        ],
      }),
    },
  ])
  // The model was offered the one tool, and given the question.
  expect(asker.requests[0]).toContain('spending_summary')
  expect(asker.requests[0]).toContain('What did we spend on food in December?')
})
