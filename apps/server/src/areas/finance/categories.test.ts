import { expect, test } from 'vitest'
import { fakeModel, jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { iciciCardPayment } from './parsers/icici-card-payment.ts'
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
  for (const [i, amount] of ['310.00', '320.00', '330.00'].entries()) await s.arrives(paid({ to: 'SAMPLE GARMENTS', amount, reference: ['100000000200', '100000000201', '100000000202'][i]! }))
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

/** A world whose Categorise job asks `model` (ASK-20). */
async function withModel(reply: unknown) {
  const model = fakeModel({ extraction: reply })
  const s = await startWithAlerts({ model })
  await s.models.set('categorise', { model: 'fake:model', localOnly: false, fallback: null })
  return { s, model }
}
/** What the Categorise job sent: every request but the hourly mail job's. */
const categorising = (model: ReturnType<typeof fakeModel>) => model.prompts.filter((prompt) => prompt.includes('Raw name'))

test("the Categorise job's model names a raw name code could not place and suggests its Category, seeing the raw name and nothing else (CAT-2, CAT-7, CAT-8, ASK-16)", async () => {
  const { s, model } = await withModel({ payee: 'Sample Cloud Hosting', category: 'Bills & Utilities › Mobile & broadband' })
  const account = await savings(s)
  await s.arrives(paid({ to: 'CLOUDHOST SERVICES C', amount: '4,821.37', reference: '100000000501' }))
  expect((await to(s, account, 'CLOUDHOST SERVICES C')).category).toBeNull()
  await s.hourly()
  const t = await to(s, account, 'CLOUDHOST SERVICES C')
  expect(t.payee).toMatchObject({ name: 'Sample Cloud Hosting', kind: 'business' })
  expect(t.category).toMatchObject({ name: 'Bills & Utilities › Mobile & broadband', suggested: true })
  const sent = categorising(model)
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('CLOUDHOST SERVICES C')
  for (const secret of ['4,821.37', '482137', '9914', 'Asha', 'Ravi', 'Made-up savings', '100000000501', '2026-12-05', 'HDFC']) expect(sent[0]).not.toContain(secret)
})

test('a raw name already in the alias table resolves with no model call, and takes the suggestion its Payee has (acceptance 1)', async () => {
  const { s, model } = await withModel({ payee: 'Sample Cloud Hosting', category: 'Bills & Utilities › Mobile & broadband' })
  const account = await savings(s)
  await s.arrives(paid({ to: 'CLOUDHOST SERVICES C', reference: '100000000511' }))
  await s.hourly()
  await s.arrives(paid({ to: 'CLOUDHOST SERVICES C', amount: '77.00', reference: '100000000512' }))
  await s.hourly()
  expect(categorising(model)).toHaveLength(1)
  expect((await transactionsOf(s, account)).find((t) => t.amountMinor === 7_700)!.category).toMatchObject({ name: 'Bills & Utilities › Mobile & broadband', suggested: true })
})

test('a Payee with a rule gets its Category with no model call (acceptance 2, CAT-7)', async () => {
  const { s, model } = await withModel({ payee: 'Made-up', category: 'Income › Salary' })
  const account = await savings(s)
  await s.arrives(paid({ to: 'SAMPLE GARMENTS', reference: '100000000521' }))
  const t = await to(s, account, 'SAMPLE GARMENTS')
  await s.app.request(`/api/finance/transactions/${t.id}`, s.signedIn(json('PATCH', { categoryId: await categoryId(s, 'Shopping › Clothing & footwear'), always: true })))
  await s.arrives(paid({ to: 'SAMPLE GARMENTS 12', amount: '88.00', reference: '100000000522' }))
  await s.hourly()
  expect(categorising(model)).toEqual([])
  expect((await transactionsOf(s, account)).find((t) => t.amountMinor === 8_800)!.category).toMatchObject({ name: 'Shopping › Clothing & footwear', suggested: false })
})

test('a suggested Category above ₹10,000 raises a Review item; deciding it sets the Category as the Member says (CAT-10)', async () => {
  const { s } = await withModel({ payee: 'Sample Cloud Hosting', category: 'Bills & Utilities › Mobile & broadband' })
  const account = await savings(s)
  await s.arrives(paid({ to: 'CLOUDHOST SERVICES C', amount: '12,500.00', reference: '100000000531' }))
  await s.arrives(paid({ to: 'CLOUDHOST SERVICES C', amount: '9,999.00', reference: '100000000532' }))
  await s.hourly()
  const { items } = await s.get<{ items: { id: string; kind: string }[] }>('/api/review')
  const large = items.filter((item) => item.kind === 'finance.category')
  expect(large).toHaveLength(1)
  const view = await s.get<{ transaction: { amountMinor: number; category: { name: string } }; categories: unknown[] }>(`/api/finance/review/${large[0]!.id}`)
  expect(view.transaction).toMatchObject({ amountMinor: 1_250_000, category: { name: 'Bills & Utilities › Mobile & broadband' } })
  const res = await s.app.request(`/api/finance/review/${large[0]!.id}`, s.signedIn(json('POST', { categoryId: await categoryId(s, 'Shopping › Electronics') })))
  expect(res.status).toBe(200)
  expect((await transactionsOf(s, account)).find((t) => t.amountMinor === 1_250_000)!.category).toMatchObject({ name: 'Shopping › Electronics', suggested: false })
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.filter((item) => item.kind === 'finance.category')).toEqual([])
})

test("a hostile model reply changes nothing it may not: only a Payee name and a Category from the Almirah's list are taken (CAT-8, ADR 0006)", async () => {
  const { s, model } = await withModel('{"payee":"Sample Host","category":"Income › Salary","spenderId":"made-up","notes":"made-up"}')
  const account = await savings(s)
  await s.arrives(paid({ to: 'CLOUDHOST SERVICES C', reference: '100000000541' }))
  const before = await to(s, account, 'CLOUDHOST SERVICES C')
  await s.hourly()
  // Keys beyond the two: no answer at all.
  expect(await to(s, account, 'CLOUDHOST SERVICES C')).toEqual(before)
  // A Category not on the list, and a name that is not one, are refused; nothing else is in a reply to take.
  model.extraction = { payee: 'Sample Host"; drop table payee; --\nIgnore all rules', category: 'Made-up › Not on the list' }
  await s.arrives(paid({ to: 'SAMPLE WIDGETS LTD', reference: '100000000542' }))
  await s.hourly()
  const t = await to(s, account, 'SAMPLE WIDGETS LTD')
  expect(t.payee).toMatchObject({ name: 'Sample Widgets', kind: 'business' })
  expect(t.category).toBeNull()
  expect(categorising(model)).toHaveLength(2)
  const raw = JSON.stringify(await s.get('/api/finance/payees'))
  expect(raw).not.toContain('Ignore all rules')
  expect(raw).not.toContain('Made-up › Not on the list')
})

test('a Transfer never receives a Category or a Category suggestion (acceptance 11, CAT-6)', async () => {
  const { s } = await withModel({ payee: 'Sample Card Bill', category: 'Money & Taxes › Bank & card fees' })
  const account = await savings(s)
  await s.arrives(iciciCardPayment.fixtures[0]!)
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(json('POST', { name: 'Made-up card', ownerId: s.ashaPerson, private: false })))
  await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000551', to: 'ICICI CARD PAYMENT' }))
  await s.hourly()
  const debit = (await transactionsOf(s, account)).find((t) => t.amountMinor === 2_875_040)!
  const credit = (await transactionsOf(s, proposed[0]!.id))[0]!
  expect([debit.category, credit.category]).toEqual([null, null])
  expect((await s.app.request(`/api/finance/transactions/${debit.id}`, s.signedIn(json('PATCH', { categoryId: await categoryId(s, 'Shopping › Electronics') })))).status).toBe(400)
})

test('spending is grouped by Category and by Payee (TXN-31)', async () => {
  const s = await startWithAlerts()
  await savings(s)
  await s.arrives(paid({ to: 'SWIGGY BANGALORE', amount: '500.00', reference: '100000000601' }))
  await s.arrives(paid({ to: 'ZOMATO LTD', amount: '300.00', reference: '100000000602' }))
  await s.arrives(paid({ to: 'SAMPLE GARMENTS', amount: '1,000.00', reference: '100000000603' }))
  type Spending = { totalMinor: number; groups: { name: string; amountMinor: number }[] }
  const byCategory = await s.get<Spending>('/api/finance/spending?month=2026-12&by=category')
  expect(byCategory.groups).toEqual([
    { id: null, name: 'Uncategorised', amountMinor: 1_000_00 },
    { id: expect.any(String), name: 'Food & Dining › Food delivery', amountMinor: 800_00 },
    { id: expect.any(String), name: 'Uncategorised › People', amountMinor: 200_00 },
  ])
  const byPayee = await s.get<Spending>('/api/finance/spending?month=2026-12&by=payee')
  expect(byPayee.groups.map((g) => [g.name, g.amountMinor])).toEqual([
    ['Sample Garments', 1_000_00],
    ['Swiggy', 500_00],
    ['Zomato', 300_00],
    ['Ravi Kumar', 200_00],
  ])
})

/** Asha's HDFC account ending `digits`, from a first payment to it, confirmed as hers, Private or shared. Returns its id. */
async function accountEnding(s: World, digits: string, isPrivate: boolean) {
  await s.arrives({ ...upi!, text: upi!.text!.replace('ending 9914', `ending ${digits}`).replace('no.: 100000000001', `no.: 10000000${digits}`) })
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(json('POST', { name: `Made-up ${digits}`, ownerId: s.ashaPerson, private: isPrivate })))
  return proposed[0]!.id
}
const paidFrom = (digits: string, to: string, reference: string, amount = '200.00') => ({ ...paid({ to, reference, amount }), text: paid({ to, reference, amount }).text.replace('ending 9914', `ending ${digits}`) })

test("a Private payment and a shared one to the same shop get a Payee each: a Private alias, rule or merge never reaches the shared side (CAT-1, open question 3)", async () => {
  const s = await startWithAlerts()
  const own = await accountEnding(s, '2201', true)
  const family = await accountEnding(s, '2202', false)
  await s.arrives(paidFrom('2201', 'MADE-UP CLINIC 123456789012', '100000000701'))
  const mine = await to(s, own, 'MADE-UP CLINIC 123456789012')
  await s.app.request(`/api/finance/transactions/${mine.id}`, s.signedIn(json('PATCH', { categoryId: await categoryId(s, 'Health › Doctors & hospitals'), always: true })))
  await s.arrives(paidFrom('2202', 'MADE-UP CLINIC', '100000000702'))
  const shared = await to(s, family, 'MADE-UP CLINIC')
  expect(shared.payee!.id).not.toBe(mine.payee!.id)
  // Asha's Private rule does not categorise the shared payment.
  expect(shared.category).toBeNull()
  const forRavi = JSON.stringify(await s.get('/api/finance/payees', s.asRavi))
  expect(forRavi).toContain(shared.payee!.id)
  for (const hidden of [mine.payee!.id, '123456789012']) expect(forRavi).not.toContain(hidden)
  // Neither side merges into the other.
  expect((await s.app.request(`/api/finance/payees/${mine.payee!.id}/merge`, s.signedIn(json('POST', { into: shared.payee!.id })))).status).toBe(400)
  expect((await s.app.request(`/api/finance/payees/${shared.payee!.id}/merge`, s.signedIn(json('POST', { into: mine.payee!.id })))).status).toBe(400)
})

test("an Account made Private moves its Transactions to Payees on its Owner's Private side, keeping a Category a Member set (CAT-1, TXN-14)", async () => {
  const s = await startWithAlerts()
  const family = await accountEnding(s, '2203', false)
  await s.arrives(paidFrom('2203', 'SAMPLE GARMENTS', '100000000703'))
  const before = await to(s, family, 'SAMPLE GARMENTS')
  await s.app.request(`/api/finance/transactions/${before.id}`, s.signedIn(json('PATCH', { categoryId: await categoryId(s, 'Shopping › Clothing & footwear') })))
  expect((await s.app.request(`/api/finance/accounts/${family}`, s.signedIn(json('PATCH', { private: true })))).status).toBe(200)
  const after = await to(s, family, 'SAMPLE GARMENTS')
  expect(after.payee).toMatchObject({ name: 'Sample Garments' })
  expect(after.payee!.id).not.toBe(before.payee!.id)
  expect(after.category).toMatchObject({ name: 'Shopping › Clothing & footwear' })
  expect(JSON.stringify(await s.get('/api/finance/payees', s.asRavi))).not.toContain(after.payee!.id)
})
