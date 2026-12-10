import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcCardDebit } from './parsers/hdfc-card-debit.ts'
import { hdfcEmandatePaid } from './parsers/hdfc-emandate-paid.ts'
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
  ['the same alert again, three days later', { date: '08-12-26' }, [2]],
  ['the same alert again, three days earlier', { date: '02-12-26' }, [2]],
  ['a different reference', { reference: '100000000099' }, [1, 1]],
  ['another amount', { amount: '201.00' }, [1, 1]],
  ['four days later', { date: '09-12-26' }, [1, 1]],
])('a second alert with %s: TXN-10 decides whether it joins, and every Capture stays linked (%#)', async (_what, change, captures) => {
  const s = await startWithAlerts()
  const account = await shared(s)
  await s.arrives(changed(change))
  expect((await transactionsOf(s, account)).map((t) => t.captures.length)).toEqual(captures)
})

test('a credit never joins a debit of the same amount, nor a payment on another Account (TXN-10)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  const other = await add(s, 'Made-up other', s.ashaPerson, 'HDFC Bank')
  await s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] }).insert('account_identifier', { id: 'made-up-9915', account_id: other, type: 'account', value: '9915' })
  await captured(s, { direction: 'credit' })
  await captured(s, { identifier: { type: 'account', value: '9915' } })
  expect((await transactionsOf(s, account)).map((t) => t.captures.length)).toEqual([1, 1])
  expect((await transactionsOf(s, other)).map((t) => t.captures.length)).toEqual([1])
})

test.each(['UTC', 'America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Kiritimati'])('the three days count across a month and a year end, whatever time zone the server runs in (%s) (TXN-10)', async (zone) => {
  const was = process.env.TZ
  process.env.TZ = zone
  try {
    const s = await startWithAlerts()
    const account = await shared(s)
    for (const [date, reference] of [['2026-12-30', '100000000061'], ['2027-01-02', '100000000061'], ['2027-01-28', '100000000062'], ['2027-01-31', '100000000062'], ['2027-02-03', '100000000062']]) {
      await captured(s, { amountMinor: 88_800, date, reference })
    }
    // Three days apart join; the last is three days after the one before it, but the Transaction it would join is dated the 28th.
    const counts = (await transactionsOf(s, account)).filter((t) => t.amountMinor === 88_800).map((t) => [t.date, t.captures.length])
    expect(counts).toEqual(expect.arrayContaining([['2026-12-30', 2], ['2027-01-28', 2], ['2027-02-03', 1]]))
  } finally {
    process.env.TZ = was
  }
})

test('two copies of one alert routed at the same moment make one Transaction (TXN-11)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  // shortcut: SQLite has one connection, so these two write transactions run one after the other; this checks the rule, not an interleaving.
  await Promise.all([captured(s, { amountMinor: 44_400, reference: '100000000071' }), captured(s, { amountMinor: 44_400, reference: '100000000071' })])
  expect((await transactionsOf(s, account)).filter((t) => t.amountMinor === 44_400).map((t) => t.captures.length)).toEqual([2])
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
  // Both now carry the alert's reference, so a third copy cannot be told to be either: it waits in Review.
  await s.arrives()
  expect((await s.get<Items>('/api/review')).items.map((item) => item.kind)).toEqual(['finance.duplicate'])
})

test('merged Captures follow their Account when it is made Private, and come back when it is open again (TXN-8)', async () => {
  const s = await startWithAlerts()
  const { proposed }: { proposed: { id: string }[] } = await (async () => {
    await s.arrives()
    return s.get('/api/finance/accounts/proposed')
  })()
  const account = proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${account}/confirm`, s.signedIn(json('POST', { name: 'Made-up own savings', ownerId: s.ashaPerson, private: false })))
  await s.arrives()
  expect(await s.seen(s.raviPerson, 'capture')).toHaveLength(2)
  await s.app.request(`/api/finance/accounts/${account}`, s.signedIn(json('PATCH', { private: true })))
  expect(await s.seen(s.raviPerson, 'capture')).toEqual([])
  await s.app.request(`/api/finance/accounts/${account}`, s.signedIn(json('PATCH', { private: false })))
  expect(await s.seen(s.raviPerson, 'capture')).toHaveLength(2)
})

/** The references of the Captures behind each Transaction on an Account, as Asha sees them. */
async function referencesOn(s: World, account: string) {
  const captures = new Map((await s.seen(s.ashaPerson, 'capture')).map((c) => [String(c.id), JSON.parse(String(c.fields)).reference]))
  return (await transactionsOf(s, account)).map((t) => t.captures.map((id) => captures.get(id)))
}

// Three Captures for 555.00 on one day: A carries no reference, B and C carry different ones. B and C are two payments,
// so they must never share a Transaction, whatever the order; A cannot be told apart from either, so it never merges.
const abc: Record<string, string | null> = { A: null, B: '100000000031', C: '100000000032' }
test.each(['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA'])('A, B and C arriving in the order %s: two references never merge, and a match with no reference to settle it goes to Review (TXN-10, TXN-12)', async (order) => {
  const s = await startWithAlerts()
  const account = await shared(s)
  for (const name of order) await captured(s, { amountMinor: 55_500, reference: abc[name] ?? null })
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

const add = async (s: World, name: string, ownerId: string | null, institution: string | null = 'HDFC Bank', as = s.signedIn) => {
  const { id }: { id: string } = await (await s.app.request('/api/finance/accounts', as(json('POST', { name, kind: 'savings', institution, currency: 'INR', ownerId })))).json()
  return id
}
/** Gives an Account the identifier HDFC alerts name, directly: no screen edits identifiers yet. */
const named9914 = (s: World, account: string) => s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] }).insert('account_identifier', { id: `made-up-${account}`, account_id: account, type: 'account', value: '9914' })

interface View {
  accounts: { id: string }[]
  candidates: { id: string; accountId: string }[]
}

test('an alert naming two Accounts can be put only in one of those two, not in any other Account of the Member (TXN-8)', async () => {
  const s = await startWithAlerts()
  const one = await add(s, 'Made-up one', s.ashaPerson)
  const two = await add(s, 'Made-up two', null)
  const cash = await add(s, 'Made-up cash', s.ashaPerson, null)
  for (const account of [one, two]) await named9914(s, account)
  await s.arrives()
  const [item] = (await s.get<Items>('/api/review')).items
  expect(item!.kind).toBe('finance.two-accounts')
  expect((await s.get<View>(`/api/finance/review/${item!.id}`)).accounts.map((a) => a.id)).toEqual([one, two])
  expect((await decide(s, item!.id, { accountId: cash })).status).toBe(400)
  expect((await decide(s, item!.id, { accountId: two })).status).toBe(200)
})

test('choosing an Account that already holds the payment raises a suspected duplicate about that Account, and a payment of its own goes there (TXN-9, TXN-12)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  const other = await add(s, 'Made-up other savings', s.ashaPerson, null)
  // The same payment could be on her other Account too: only the Account she chose is asked about.
  await s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] }).insert('transaction', { id: 'made-up-other', account_id: other, on_date: '2026-12-05', amount_minor: 20_000, currency: 'INR', direction: 'debit', status: 'provisional' })
  await captured(s, { identifier: null, reference: null })
  const [first] = (await s.get<Items>('/api/review')).items
  expect((await decide(s, first!.id, { accountId: account })).status).toBe(200)
  const [item] = (await s.get<Items>('/api/review')).items
  expect(item!.kind).toBe('finance.duplicate')
  const view = await s.get<View>(`/api/finance/review/${item!.id}`)
  expect(view.candidates.map((t) => t.accountId)).toEqual([account])
  expect((await decide(s, item!.id, { transactionId: null })).status).toBe(200)
  expect(await transactionsOf(s, account)).toHaveLength(2)
  expect(await transactionsOf(s, other)).toHaveLength(1)
})

test('a suspected duplicate on an Account the Almirah owns is for any Full Member to decide; on a Member\'s own Account, for that Owner alone (ADR 0003, APP-12)', async () => {
  const s = await startWithAlerts()
  const { item } = await duplicate(s)
  expect((await s.get<Items>('/api/review', s.asRavi)).items.map((i) => i.id)).toEqual([item])
  expect((await decide(s, item, { transactionId: null }, s.asRavi)).status).toBe(200)
  expect((await s.get<Items>('/api/review')).items).toEqual([])

  // Asha's own Account, open to every Full Member: Ravi sees the Account, but not the item about it.
  const own = await add(s, 'Made-up own savings', s.ashaPerson)
  await captured(s, { identifier: null, amountMinor: 77_700, reference: '100000000041' })
  await decide(s, (await s.get<Items>('/api/review')).items[0]!.id, { accountId: own })
  await captured(s, { identifier: null, amountMinor: 77_700, reference: null })
  await decide(s, (await s.get<Items>('/api/review')).items[0]!.id, { accountId: own })
  const [held] = (await s.get<Items>('/api/review')).items
  expect(held!.kind).toBe('finance.duplicate')
  expect((await transactionsOf(s, own, s.asRavi))).toHaveLength(1)
  expect((await s.get<Items>('/api/review', s.asRavi)).items).toEqual([])
  expect((await decide(s, held!.id, { transactionId: null }, s.asRavi)).status).toBe(404)
})

const unmerge = (s: World, id: string, captureId: string) => s.app.request(`/api/finance/transactions/${id}/unmerge`, s.signedIn(json('POST', { captureId })))

test('undoing a merge leaves the original Transaction as its remaining Captures say: a later copy of the split alert then joins the split one alone (TXN-15, TXN-10)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  // A, with no reference, then B for the same payment: the Member says B is A's.
  await captured(s, { amountMinor: 55_500, reference: null })
  const { id: b } = await captured(s, { amountMinor: 55_500, reference: '100000000031' })
  const [t1] = (await transactionsOf(s, account)).filter((t) => t.amountMinor === 55_500)
  await decide(s, (await s.get<Items>('/api/review')).items[0]!.id, { transactionId: t1!.id })
  expect((await unmerge(s, t1!.id, b)).status).toBe(200)
  // B's copy matches the Transaction B now makes alone, by its reference; A's Transaction has none, so it no longer matches it.
  await captured(s, { amountMinor: 55_500, reference: '100000000031' })
  expect((await s.get<Items>('/api/review')).items).toEqual([])
  expect((await referencesOn(s, account)).filter((refs) => !refs.includes('100000000001'))).toEqual(expect.arrayContaining([[null], ['100000000031', '100000000031']]))
})

test('a Capture split off by undoing a merge, or placed by a Review decision, has the Spender its identifier names, as one routed directly does (TXN-17)', async () => {
  const s = await startWithAlerts()
  const account = await shared(s)
  await heldByRavi(s, account)
  await s.arrives()
  const [merged] = await transactionsOf(s, account)
  await unmerge(s, merged!.id, merged!.captures[1]!)
  expect((await transactionsOf(s, account)).map((t) => t.spenderId)).toEqual([s.raviPerson, s.raviPerson])

  // An alert naming account ending 9914, which two of her Accounts carry: placed by her decision, it is still Ravi's card.
  const two = await add(s, 'Made-up two', null)
  await named9914(s, two)
  await captured(s, { amountMinor: 66_600, reference: '100000000051' })
  await decide(s, (await s.get<Items>('/api/review')).items[0]!.id, { accountId: account })
  expect((await transactionsOf(s, account)).find((t) => t.amountMinor === 66_600)!.spenderId).toBe(s.raviPerson)
})

test("confirming a proposed Account keeps a Spender the Member set on its Transaction, whoever the new Owner is (TXN-14, TXN-17)", async () => {
  const s = await startWithAlerts()
  await s.arrives()
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  const [transaction] = await transactionsOf(s, proposed[0]!.id)
  await s.app.request(`/api/finance/transactions/${transaction!.id}`, s.signedIn(json('PATCH', { spenderId: s.ashaPerson })))
  await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(json('POST', { name: "Made-up Ravi's savings", ownerId: s.raviPerson, private: false })))
  expect((await transactionsOf(s, proposed[0]!.id)).map((t) => t.spenderId)).toEqual([s.ashaPerson])
})

/**
 * The family's savings Account, at HDFC Bank but not yet named by any identifier, already holds a payment (entered before
 * any alert, set up directly); then Asha's alert for it proposes an Account, which she attaches to the savings (TXN-8).
 */
async function attaching(s: World, held: { reference: string | null; amount?: number; notes?: string }) {
  const savings = await add(s, 'Made-up family savings', null)
  const asha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  await asha.insert('transaction', { id: 'made-up-held', account_id: savings, on_date: '2026-12-05', amount_minor: held.amount ?? 20_000, currency: 'INR', direction: 'debit', status: 'provisional', reference: held.reference, ...(held.notes && { notes: held.notes, member_set: '["notes"]' }) })
  await s.arrives()
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  return { savings, proposal: proposed[0]!.id }
}
const attach = (s: World, proposal: string, accountId: string) => s.app.request(`/api/finance/accounts/${proposal}/confirm`, s.signedIn(json('POST', { accountId })))

test('attaching a proposed Account whose payment the Account holds already merges the two: one Transaction, with the alert behind it (TXN-8, TXN-10)', async () => {
  const s = await startWithAlerts()
  const { savings, proposal } = await attaching(s, { reference: '100000000001' })
  expect((await attach(s, proposal, savings)).status).toBe(200)
  expect(await transactionsOf(s, savings)).toEqual([expect.objectContaining({ id: 'made-up-held', captures: [expect.any(String)] })])
})

test('a payment the Account does not hold moves in as it is (TXN-8)', async () => {
  const s = await startWithAlerts()
  const { savings, proposal } = await attaching(s, { reference: '100000000001', amount: 30_000 })
  await attach(s, proposal, savings)
  expect(await transactionsOf(s, savings)).toHaveLength(2)
})

test('a payment that may be one the Account holds, with no reference to settle it, moves in and waits in Review, for any Full Member as the Almirah owns it; deciding it merges them (TXN-8, TXN-12)', async () => {
  const s = await startWithAlerts()
  const { savings, proposal } = await attaching(s, { reference: null })
  await attach(s, proposal, savings)
  expect(await transactionsOf(s, savings)).toHaveLength(2)
  const [item] = (await s.get<Items>('/api/review', s.asRavi)).items
  expect(item!.kind).toBe('finance.duplicate')
  expect((await s.get<View>(`/api/finance/review/${item!.id}`, s.asRavi)).candidates.map((t) => t.id)).toEqual(['made-up-held'])
  expect((await decide(s, item!.id, { transactionId: 'made-up-held' }, s.asRavi)).status).toBe(200)
  expect(await transactionsOf(s, savings)).toEqual([expect.objectContaining({ id: 'made-up-held', captures: [expect.any(String)] })])
  expect((await s.get<Items>('/api/review')).items).toEqual([])
})

test("a match whose Member edits disagree is not merged but waits in Review; edits on one side only are kept on the merged Transaction (TXN-8, TXN-14)", async () => {
  const s = await startWithAlerts()
  const { savings, proposal } = await attaching(s, { reference: '100000000001', notes: 'Made-up: school fees' })
  const [mine] = await transactionsOf(s, proposal)
  await s.app.request(`/api/finance/transactions/${mine!.id}`, s.signedIn(json('PATCH', { notes: 'Made-up: rent' })))
  await attach(s, proposal, savings)
  expect(await transactionsOf(s, savings)).toHaveLength(2)
  expect((await s.get<Items>('/api/review')).items.map((i) => i.kind)).toEqual(['finance.duplicate'])

  const other = await startWithAlerts()
  const second = await attaching(other, { reference: '100000000001' })
  const [theirs] = await transactionsOf(other, second.proposal)
  await other.app.request(`/api/finance/transactions/${theirs!.id}`, other.signedIn(json('PATCH', { notes: 'Made-up: rent' })))
  await attach(other, second.proposal, second.savings)
  expect(await transactionsOf(other, second.savings)).toEqual([expect.objectContaining({ id: 'made-up-held', notes: 'Made-up: rent' })])
})

test("a proposed Account attaches only to the Member's own Account or the Almirah's, as alerts are routed (TXN-8)", async () => {
  const s = await startWithAlerts()
  const ravis = await add(s, "Made-up Ravi's savings", s.raviPerson, 'HDFC Bank', s.asRavi)
  await s.arrives()
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  expect((await attach(s, proposed[0]!.id, ravis)).status).toBe(400)
})

test("HDFC's card alert and its e-mandate alert for one payment end as one Transaction: the second, which no reference settles, waits in Review as a suspected duplicate, and the Member's answer merges them (TXN-10, TXN-12, ADR 0013)", async () => {
  const s = await startWithAlerts()
  await s.arrives(hdfcCardDebit.fixtures[0])
  await s.arrives(hdfcEmandatePaid.fixtures[0])
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  expect(proposed).toHaveLength(1)
  const [card] = await transactionsOf(s, proposed[0]!.id)
  const { items } = await s.get<Items>('/api/review')
  expect(items).toEqual([{ id: expect.any(String), kind: 'finance.duplicate' }])
  expect((await decide(s, items[0]!.id, { transactionId: card!.id })).status).toBe(200)
  expect(await transactionsOf(s, proposed[0]!.id)).toEqual([expect.objectContaining({ id: card!.id, amountMinor: 482_137, date: '2026-12-03', captures: [expect.any(String), expect.any(String)] })])
})

test("HDFC's card alert and an e-mandate alert of the same card, amount, day and payee may be two payments: the second is never merged by itself, and the Member's answer that it is a payment of its own keeps two Transactions (TXN-10, TXN-12)", async () => {
  const s = await startWithAlerts()
  await s.arrives(hdfcCardDebit.fixtures[0])
  await s.arrives(hdfcEmandatePaid.fixtures[0])
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  expect(await transactionsOf(s, proposed[0]!.id)).toHaveLength(1)
  const { items } = await s.get<Items>('/api/review')
  expect(items).toEqual([{ id: expect.any(String), kind: 'finance.duplicate' }])
  expect((await decide(s, items[0]!.id, { transactionId: null })).status).toBe(200)
  expect((await transactionsOf(s, proposed[0]!.id)).map((t) => t.captures.length)).toEqual([1, 1])
})

test("a Category or Payee a Member set survives a merge, and two that disagree keep the two apart (TXN-14, review finding 3)", async () => {
  const s = await startWithAlerts()
  const pickIn = async (w: World, name: string) => (await w.get<{ categories: { id: string; name: string }[] }>('/api/finance/categories')).categories.find((c) => c.name === name)!.id
  const pick = (name: string) => pickIn(s, name)
  const { savings, proposal } = await attaching(s, { reference: '100000000001' })
  const [mine] = await transactionsOf(s, proposal)
  await s.app.request(`/api/finance/transactions/${mine!.id}`, s.signedIn(json('PATCH', { categoryId: await pick('Home & Family › Household help') })))
  await attach(s, proposal, savings)
  const [merged] = await transactionsOf(s, savings)
  expect(merged).toMatchObject({ id: 'made-up-held', category: { name: 'Home & Family › Household help' } })

  const other = await startWithAlerts()
  const second = await attaching(other, { reference: '100000000001' })
  const asha = other.visibility.scoped<any>({ personId: other.ashaPerson, role: 'full', guardianOf: [] })
  await asha.update('transaction', 'made-up-held', { category_id: await pickIn(other, 'Shopping › Electronics'), member_set: '["category_id"]' })
  const [theirs] = await transactionsOf(other, second.proposal)
  await other.app.request(`/api/finance/transactions/${theirs!.id}`, other.signedIn(json('PATCH', { categoryId: await pickIn(other, 'Home & Family › Household help') })))
  await attach(other, second.proposal, second.savings)
  expect(await transactionsOf(other, second.savings)).toHaveLength(2)
})
