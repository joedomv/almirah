import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'

// Captures merging into Transactions, and the Review items they raise: TXN-9 to TXN-15, APP-11 to APP-14.

const [upi] = hdfcUpiDebit.fixtures
type World = Awaited<ReturnType<typeof startWithAlerts>>

interface Transaction {
  id: string
  date: string
  amountMinor: number
  spenderId: string | null
  notes: string | null
  captures: string[]
}

/** The made-up UPI alert, changed: another amount, day or reference, written as the alert writes them. */
const changed = ({ amount = '200.00', date = '05-12-26', reference = '100000000001' }) => ({
  ...upi!,
  text: upi!.text!.replace('Rs.200.00', `Rs.${amount}`).replace('on 05-12-26', `on ${date}`).replace('no.: 100000000001', `no.: ${reference}`),
})

/** The Almirah's HDFC account ending 9914, which Asha and Ravi share: confirmed from her first alert. */
async function shared(s: World) {
  await s.arrives()
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(json('POST', { name: 'Made-up joint savings', ownerId: null, private: false })))
  return proposed[0]!.id
}

const transactionsOf = async (s: World, accountId: string, as = s.signedIn) => (await s.get<{ transactions: Transaction[] }>(`/api/finance/transactions?accountId=${accountId}`, as)).transactions

test('two alerts for one payment, from two Members\' inboxes, make one Transaction with two Captures (TXN-10, TXN-11, acceptance 1)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  await s.connect(s.asRavi, 'ravi@example.test')
  await s.arrives(upi, 'ravi@example.test')
  const transactions = await transactionsOf(s, account)
  expect(transactions).toHaveLength(1)
  expect(transactions[0]!.captures).toHaveLength(2)
})

test.each([
  ['the same alert again, three days later', { date: '08-12-26' }, 1],
  ['a different reference', { reference: '100000000099' }, 2],
  ['another amount', { amount: '201.00' }, 2],
  ['four days later', { date: '09-12-26' }, 2],
])('a second alert with %s: TXN-10 decides whether it joins (%#)', async (_what, change, expected) => {
  const s = await startWithAlerts()
  const account = await shared(s)
  await s.arrives(changed(change))
  expect(await transactionsOf(s, account)).toHaveLength(expected)
})
