import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'
import { capturing } from './proposed.ts'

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

/** A Capture that arrived in Asha's inbox with these fields, routed as the fetch job routes one (CAP-16). */
async function captured(s: World, fields: Record<string, unknown>) {
  const asha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  const id = `made-up-capture-${Math.random()}`
  const all = { ...upi!.fields, ...fields }
  await asha.insert('capture', { id, kind: 'finance.alert.made-up', person_id: s.ashaPerson, private: 1, source: 'gmail', raw_text: 'Made-up alert', fields: JSON.stringify(all) })
  const status = await asha.transaction((write) => capturing.route({ id, kind: 'finance.alert.made-up', personId: s.ashaPerson, fields: all }, write))
  return { id, status }
}

interface Items {
  items: { id: string; kind: string }[]
}

test('a Capture that names no account raises a Review item for its Member alone, and makes no Transaction or Account (TXN-9, APP-12, acceptance 9)', async () => {
  const s = await startWithAlerts()
  const { status } = await captured(s, { identifier: null })
  expect(status).toBe('review')
  expect(await s.get<Items>('/api/review')).toEqual({ items: [{ id: expect.any(String), kind: 'finance.no-account' }] })
  expect(await s.get<Items>('/api/review', s.asRavi)).toEqual({ items: [] })
  expect(await s.seen(s.ashaPerson, 'transaction')).toEqual([])
  expect(await s.seen(s.ashaPerson, 'account')).toEqual([])
})

const decide = (s: World, id: string, body: unknown, as = s.signedIn) => s.app.request(`/api/finance/review/${id}`, as(json('POST', body)))

test('deciding which Account an alert that names none is about makes its Transaction there, and the item goes; nobody else may decide it (TXN-9, APP-14)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  await captured(s, { identifier: null, amountMinor: 99_900, reference: '100000000077' })
  const [item] = (await s.get<Items>('/api/review')).items
  // Ravi sees the Account, but the item is not his: to him it does not exist.
  expect((await decide(s, item!.id, { accountId: account }, s.asRavi)).status).toBe(404)
  expect((await decide(s, item!.id, { accountId: 'made-up-missing' })).status).toBe(400)
  expect((await decide(s, item!.id, { accountId: account })).status).toBe(200)
  expect((await transactionsOf(s, account)).map((t) => t.amountMinor)).toEqual([99_900, 20_000])
  expect(await s.get<Items>('/api/review')).toEqual({ items: [] })
})

/** Two payments of the same amount on one day, then an alert with no reference that could be either: a suspected duplicate. */
async function duplicate(s: World) {
  const account = await shared(s)
  await s.arrives(changed({ reference: '100000000002' }))
  const { status, id } = await captured(s, { reference: null })
  expect(status).toBe('review')
  const { items } = await s.get<Items>('/api/review')
  expect(items).toEqual([{ id: expect.any(String), kind: 'finance.duplicate' }])
  return { account, item: items[0]!.id, capture: id }
}

test('a Capture that two Transactions qualify for goes to Review as a suspected duplicate; the Member says which one it is (TXN-12)', async () => {
  const s = await startWithAlerts()
  const { account, item, capture } = await duplicate(s)
  const [newer, older] = await transactionsOf(s, account)
  expect((await decide(s, item, { transactionId: 'made-up-missing' })).status).toBe(400)
  expect((await decide(s, item, { transactionId: older!.id })).status).toBe(200)
  const after = await transactionsOf(s, account)
  expect(after.find((t) => t.id === older!.id)!.captures).toContain(capture)
  expect(after.find((t) => t.id === newer!.id)!.captures).toHaveLength(1)
  expect(await s.get<Items>('/api/review')).toEqual({ items: [] })
})

test('or says it is a payment of its own, which makes a new Transaction (TXN-12)', async () => {
  const s = await startWithAlerts()
  const { account, item } = await duplicate(s)
  expect((await decide(s, item, { transactionId: null })).status).toBe(200)
  expect(await transactionsOf(s, account)).toHaveLength(3)
})

test('a Member can dismiss an item of theirs: the Capture is kept, set aside, and makes nothing (APP-14)', async () => {
  const s = await startWithAlerts()
  const { id } = await captured(s, { identifier: null })
  const [item] = (await s.get<Items>('/api/review')).items
  expect((await s.app.request(`/api/review/${item!.id}`, s.asRavi({ method: 'DELETE' }))).status).toBe(404)
  expect((await s.app.request(`/api/review/${item!.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect(await s.get<Items>('/api/review')).toEqual({ items: [] })
  expect(await s.seen(s.ashaPerson, 'capture')).toEqual([expect.objectContaining({ id, status: 'ignored' })])
})

/** The shared account's identifier now names Ravi as the holder of the card it belongs to, so a later alert says he spent it (TXN-17). */
async function heldByRavi(s: World, account: string) {
  const asha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  const [identifier] = await asha.selectFrom('account_identifier').select('id').where('account_id', '=', account).execute()
  await asha.update('account_identifier', identifier.id, { holder_id: s.raviPerson })
}

test('without a Member\'s edit, a Capture that merges later can change the Spender: one that names a holder sets it (TXN-17)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  await heldByRavi(s, account)
  await s.arrives()
  expect((await transactionsOf(s, account)).map((t) => t.spenderId)).toEqual([s.raviPerson])
})

test('the Spender and notes a Member set are never changed by a later Capture (TXN-14, acceptance 3)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  const [transaction] = await transactionsOf(s, account)
  const edit = (body: unknown) => s.app.request(`/api/finance/transactions/${transaction!.id}`, s.signedIn(json('PATCH', body)))
  expect((await edit({ spenderId: 'made-up-missing' })).status).toBe(400)
  expect((await edit({ notes: 42 })).status).toBe(400)
  expect((await s.app.request(`/api/finance/transactions/made-up-missing`, s.signedIn(json('PATCH', { notes: 'Made-up' })))).status).toBe(404)
  expect((await edit({ spenderId: s.ashaPerson, notes: 'Made-up note: lunch for the team' })).status).toBe(200)
  await heldByRavi(s, account)
  await s.arrives()
  expect(await transactionsOf(s, account)).toEqual([expect.objectContaining({ spenderId: s.ashaPerson, notes: 'Made-up note: lunch for the team', captures: [expect.any(String), expect.any(String)] })])
})

test('undoing a merge splits the chosen Capture into a Transaction of its own; each Capture stays linked to one (TXN-15, acceptance 4)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  await s.arrives()
  const [merged] = await transactionsOf(s, account)
  const second = merged!.captures[1]!
  const unmerge = (id: string, body: unknown, as = s.signedIn) => s.app.request(`/api/finance/transactions/${id}/unmerge`, as(json('POST', body)))
  expect((await unmerge(merged!.id, { captureId: 'made-up-missing' })).status).toBe(400)
  expect((await unmerge('made-up-missing', { captureId: second })).status).toBe(404)
  expect((await unmerge(merged!.id, { captureId: second })).status).toBe(200)
  const after = await transactionsOf(s, account)
  expect(after.map((t) => t.captures)).toEqual(expect.arrayContaining([[merged!.captures[0]], [second]]))
  expect(after.map((t) => [t.amountMinor, t.date])).toEqual([[20_000, '2026-12-05'], [20_000, '2026-12-05']])
  // A Transaction's last Capture cannot be split from it.
  expect((await unmerge(merged!.id, { captureId: merged!.captures[0] })).status).toBe(400)
})

/** The references of the Captures behind each Transaction on an Account, as Asha sees them. */
async function referencesOn(s: World, account: string) {
  const captures = new Map((await s.seen(s.ashaPerson, 'capture')).map((c) => [String(c.id), JSON.parse(String(c.fields)).reference]))
  return (await transactionsOf(s, account)).map((t) => t.captures.map((id) => captures.get(id)))
}

// Three Captures for 555.00 on one day: A carries no reference, B and C carry different ones. B and C are two payments,
// so they must never share a Transaction, whatever the order; A cannot be told apart from either, so it never merges.
const abc = { A: null, B: '100000000031', C: '100000000032' } as const
test.each(['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA'])('A, B and C arriving in the order %s: two references never merge, and a match with no reference to settle it goes to Review (TXN-10, TXN-12)', async (order) => {
  const s = await startWithAlerts()
  const account = await shared(s)
  for (const name of order) await captured(s, { amountMinor: 55_500, reference: abc[name as keyof typeof abc] })
  const on = (await referencesOn(s, account)).filter((refs) => !refs.includes('100000000001'))
  // Nothing was merged automatically: every Transaction has one Capture. A, first, is a Transaction of its own; later, it waits.
  expect(on.every((refs) => refs.length === 1)).toBe(true)
  const { items } = await s.get<Items>('/api/review')
  expect(items.length).toBeGreaterThan(0)
  expect(items.every((item) => item.kind === 'finance.duplicate')).toBe(true)
})

test("a Transaction's reference is the one any of its Captures carries: once a Member joins a referenced Capture to one that had none, a different reference no longer matches it (TXN-10)", async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  await captured(s, { amountMinor: 55_500, reference: null })
  await captured(s, { amountMinor: 55_500, reference: '100000000031' })
  const [item] = (await s.get<Items>('/api/review')).items
  const [made] = (await transactionsOf(s, account)).filter((t) => t.amountMinor === 55_500)
  expect((await decide(s, item!.id, { transactionId: made!.id })).status).toBe(200)
  await captured(s, { amountMinor: 55_500, reference: '100000000032' })
  expect((await referencesOn(s, account)).filter((refs) => !refs.includes('100000000001'))).toEqual(expect.arrayContaining([[null, '100000000031'], ['100000000032']]))
  expect((await s.get<Items>('/api/review')).items).toEqual([])
})

test('references written with other spacing, hyphens or case are the same reference (TXN-10)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  await captured(s, { amountMinor: 55_500, reference: 'ab-1234 5678' })
  await captured(s, { amountMinor: 55_500, reference: 'AB12345678' })
  expect((await referencesOn(s, account)).filter((refs) => !refs.includes('100000000001'))).toEqual([['ab-1234 5678', 'AB12345678']])
})
