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

/** The id of a Category by its name as a Member reads it, from the list. */
const categoryId = async (s: World, name: string) => (await s.get<{ categories: { id: string; name: string }[] }>('/api/finance/categories')).categories.find((c) => c.name === name)!.id

test('a correction with "always for this Payee" re-categorises its past Transactions, except one a Member set by hand, and its next ones (CAT-9, TXN-14, acceptance 3)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  for (const [i, amount] of ['310.00', '320.00', '330.00'].entries()) await s.arrives(paid({ to: 'SAMPLE GARMENTS', amount, reference: `10000000020${i}` }))
  const [byHand, corrected, other] = (await transactionsOf(s, account)).filter((t) => t.description === 'SAMPLE GARMENTS')
  expect(corrected!.category).toBeNull()
  await s.app.request(`/api/finance/transactions/${byHand!.id}`, s.signedIn(json('PATCH', { categoryId: await categoryId(s, 'Home & Family › Gifts & occasions') })))
  const clothing = await categoryId(s, 'Shopping › Clothing & footwear')
  expect((await s.app.request(`/api/finance/transactions/${corrected!.id}`, s.signedIn(json('PATCH', { categoryId: clothing, always: true })))).status).toBe(200)
  await s.arrives(paid({ to: 'SAMPLE GARMENTS', amount: '340.00', reference: '100000000209' }))
  const after = (await transactionsOf(s, account)).filter((t) => t.description === 'SAMPLE GARMENTS')
  const named = (id: string) => after.find((t) => t.id === id)!.category?.name
  expect(named(byHand!.id)).toBe('Home & Family › Gifts & occasions')
  expect(named(corrected!.id)).toBe('Shopping › Clothing & footwear')
  expect(named(other!.id)).toBe('Shopping › Clothing & footwear')
  expect(after.find((t) => t.amountMinor === 34_000)!.category).toMatchObject({ name: 'Shopping › Clothing & footwear', suggested: false })
})

test('a UPI payment to a person gets "Uncategorised › People", and the model is never asked about it (CAT-3, CAT-12)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  const t = await to(s, account, 'RAVI KUMAR')
  expect(t.payee).toMatchObject({ name: 'Ravi Kumar', kind: 'person' })
  expect(t.category).toMatchObject({ name: 'Uncategorised › People', suggested: false })
})

test('a Full Member renames a Payee and merges two: aliases and Transactions follow; a Limited Member may do neither (CAT-4, HH-29)', async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'SAMPLE GARMENTS', reference: '100000000301' }))
  await s.arrives(paid({ to: 'SAMPLE GARMENT HOUSE', reference: '100000000302' }))
  const one = (await to(s, account, 'SAMPLE GARMENTS')).payee!
  const two = (await to(s, account, 'SAMPLE GARMENT HOUSE')).payee!
  expect(one.id).not.toBe(two.id)
  const asKiran = await s.join('Kiran Example', 'kiran@example.test', 'limited')
  expect((await s.app.request(`/api/finance/payees/${one.id}`, asKiran(json('PATCH', { name: 'Made-up' })))).status).toBe(403)
  expect((await s.app.request(`/api/finance/payees/${two.id}/merge`, asKiran(json('POST', { into: one.id })))).status).toBe(403)
  expect((await s.app.request(`/api/finance/payees/${one.id}`, s.signedIn(json('PATCH', { name: 'Sample Garments Co-op' })))).status).toBe(200)
  expect((await s.app.request(`/api/finance/payees/${two.id}/merge`, s.signedIn(json('POST', { into: one.id })))).status).toBe(200)
  expect((await to(s, account, 'SAMPLE GARMENT HOUSE')).payee).toMatchObject({ id: one.id, name: 'Sample Garments Co-op' })
  const { payees } = await s.get<{ payees: { id: string; aliases: string[] }[] }>('/api/finance/payees')
  expect(payees.find((p) => p.id === one.id)!.aliases).toEqual(['SAMPLE GARMENT HOUSE', 'SAMPLE GARMENTS'])
  expect(payees.some((p) => p.id === two.id)).toBe(false)
  // The next payment under the merged-away raw name finds the Payee it became, through its alias (CAT-2).
  await s.arrives(paid({ to: 'SAMPLE GARMENT HOUSE', amount: '99.00', reference: '100000000303' }))
  expect((await transactionsOf(s, account)).find((t) => t.amountMinor === 9_900)!.payee!.id).toBe(one.id)
})

test('the built-in list is two levels, with income Categories; a Full Member adds, renames and deletes, and a Limited Member may not (CAT-5)', async () => {
  const s = await startWithAlerts()
  const { categories } = await s.get<{ categories: { id: string; name: string; parentId: string | null; kind: string }[] }>('/api/finance/categories')
  expect(categories.filter((c) => c.parentId === null).length).toBeGreaterThanOrEqual(10)
  expect(categories.length).toBeGreaterThanOrEqual(60)
  expect(categories.find((c) => c.name === 'Income › Salary')).toMatchObject({ kind: 'income' })
  const asKiran = await s.join('Kiran Example', 'kiran@example.test', 'limited')
  expect((await s.app.request('/api/finance/categories', asKiran(json('POST', { name: 'Made-up' })))).status).toBe(403)
  const group = categories.find((c) => c.name === 'Home & Family')!
  const made: { id: string } = await (await s.app.request('/api/finance/categories', s.signedIn(json('POST', { name: 'Made-up plants', parentId: group.id })))).json()
  // Two levels only.
  expect((await s.app.request('/api/finance/categories', s.signedIn(json('POST', { name: 'Made-up deeper', parentId: made.id })))).status).toBe(400)
  expect((await s.app.request(`/api/finance/categories/${made.id}`, s.signedIn(json('PATCH', { name: 'Made-up garden' })))).status).toBe(200)
  expect(await categoryId(s, 'Home & Family › Made-up garden')).toBe(made.id)
  // Payments to people need their Category.
  expect((await s.app.request(`/api/finance/categories/${await categoryId(s, 'Uncategorised › People')}`, s.signedIn({ method: 'DELETE' }))).status).toBe(400)
})

test("deleting a Category moves its Transactions, and its Payees' rules, to its parent; deleting a group, to Uncategorised (CAT-11)", async () => {
  const s = await startWithAlerts()
  const account = await savings(s)
  await s.arrives(paid({ to: 'SAMPLE GARMENTS', reference: '100000000401' }))
  const t = await to(s, account, 'SAMPLE GARMENTS')
  const garden: { id: string } = await (await s.app.request('/api/finance/categories', s.signedIn(json('POST', { name: 'Made-up garden', parentId: await categoryId(s, 'Home & Family') })))).json()
  await s.app.request(`/api/finance/transactions/${t.id}`, s.signedIn(json('PATCH', { categoryId: garden.id, always: true })))
  expect((await s.app.request(`/api/finance/categories/${garden.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect((await to(s, account, 'SAMPLE GARMENTS')).category!.name).toBe('Home & Family')
  const { payees } = await s.get<{ payees: { id: string; rule: { name: string } | null }[] }>('/api/finance/payees')
  expect(payees.find((p) => p.id === t.payee!.id)!.rule).toMatchObject({ name: 'Home & Family' })
  const lone: { id: string } = await (await s.app.request('/api/finance/categories', s.signedIn(json('POST', { name: 'Made-up group' })))).json()
  await s.app.request(`/api/finance/transactions/${t.id}`, s.signedIn(json('PATCH', { categoryId: lone.id })))
  await s.app.request(`/api/finance/categories/${lone.id}`, s.signedIn({ method: 'DELETE' }))
  expect((await to(s, account, 'SAMPLE GARMENTS')).category).toBeNull()
})
