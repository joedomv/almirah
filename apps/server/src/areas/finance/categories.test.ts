import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'

// Payees and Categories: CAT-1 to CAT-11, TXN-14, TXN-22, TXN-31. Every name and amount here is made up.

type World = Awaited<ReturnType<typeof startWithAlerts>>

interface Transaction {
  id: string
  amountMinor: number
  direction: 'debit' | 'credit'
  description: string | null
  payee: { id: string; name: string; kind: 'person' | 'business' } | null
  category: { id: string; name: string; suggested: boolean } | null
}

const [upi] = hdfcUpiDebit.fixtures

/** A made-up UPI debit from HDFC savings ending 9914, to `to`, as the alert writes it. */
const paid = ({ amount = '200.00', date = '05-12-26', reference = '100000000001', to = 'RAVI KUMAR' }) => ({
  ...upi!,
  text: upi!.text!.replace('Rs.200.00', `Rs.${amount}`).replace('on 05-12-26', `on ${date}`).replace('no.: 100000000001', `no.: ${reference}`).replace('(RAVI KUMAR)', `(${to})`),
})

/** Asha's HDFC savings, confirmed as hers and shared, from a first ₹200 payment to a person. Returns its id. */
async function savings(s: World, isPrivate = false) {
  await s.arrives(upi!)
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  const id = proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${id}/confirm`, s.signedIn(json('POST', { name: 'Made-up savings', ownerId: s.ashaPerson, private: isPrivate })))
  return id
}

const transactionsOf = async (s: World, accountId: string, as = s.signedIn) => (await s.get<{ transactions: Transaction[] }>(`/api/finance/transactions?accountId=${accountId}`, as)).transactions
/** The Transaction a payment to `to` made. */
const to = async (s: World, accountId: string, description: string) => (await transactionsOf(s, accountId)).find((t) => t.description === description)!

test('a payment to a merchant on the built-in list gets that Payee, a business, and its Category (CAT-1, CAT-2, CAT-3, CAT-7)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'SWIGGY BANGALORE', reference: '100000000101' }))
  const t = await to(s, account, 'SWIGGY BANGALORE')
  expect(t.payee).toMatchObject({ name: 'Swiggy', kind: 'business' })
  expect(t.category).toMatchObject({ name: 'Food & Dining › Food delivery', suggested: false })
})
