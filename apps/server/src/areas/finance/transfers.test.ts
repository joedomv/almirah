import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'
import { hdfcNachDebit } from './parsers/hdfc-nach-debit.ts'
import { capturing } from './proposed.ts'
import { iciciCardPayment } from './parsers/icici-card-payment.ts'

// Transfers between the Almirah's own Accounts, refunds, and the spending total: TXN-18 to TXN-22, TXN-29 to TXN-31.

type World = Awaited<ReturnType<typeof startWithAlerts>>

interface Transaction {
  id: string
  amountMinor: number
  direction: 'debit' | 'credit'
  transfer: { id: string; otherId: string } | null
}

const [upi] = hdfcUpiDebit.fixtures
const [cardPayment] = iciciCardPayment.fixtures

/** A made-up UPI debit from HDFC savings ending 9914, as the alert writes it. */
const paid = ({ amount = '200.00', date = '05-12-26', reference = '100000000001', to = 'RAVI KUMAR' }) => ({
  ...upi!,
  text: upi!.text!.replace('Rs.200.00', `Rs.${amount}`).replace('on 05-12-26', `on ${date}`).replace('no.: 100000000001', `no.: ${reference}`).replace('(RAVI KUMAR)', `(${to})`),
})

/** An alert arrives in Asha's inbox and the Account it proposes is confirmed as hers, shared. Returns the Account's id. */
async function confirmed(s: World, alert: Parameters<World['arrives']>[0], name: string) {
  await s.arrives(alert)
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  const id = proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${id}/confirm`, s.signedIn(json('POST', { name, ownerId: s.ashaPerson, private: false })))
  return id
}

const transactionsOf = async (s: World, accountId: string, as = s.signedIn) => (await s.get<{ transactions: Transaction[] }>(`/api/finance/transactions?accountId=${accountId}`, as)).transactions

/** Asha's HDFC savings (from a ₹200 UPI payment on 5 December) and her ICICI card (from a ₹28,750.40 bill payment received on 22 November). */
async function savingsAndCard(s: World) {
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const card = await confirmed(s, cardPayment!, 'Made-up card')
  return { savings, card }
}

test('a card bill payment seen in the savings Account and on the card is one Transfer (TXN-18, TXN-19, acceptance 5)', async () => {
  const s = await startWithAlerts()
  const { savings, card } = await savingsAndCard(s)
  await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' }))
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 2_875_040)
  const [credit] = await transactionsOf(s, card)
  expect(debit!.transfer).toEqual({ id: expect.any(String), otherId: credit!.id })
  expect(credit!.transfer).toEqual({ id: debit!.transfer!.id, otherId: debit!.id })
})

interface Spending {
  currency: string
  totalMinor: number
  groups: { id: string | null; name: string; amountMinor: number }[]
  unconverted: { currency: string; amountMinor: number }[]
  asVisibleToYou: boolean
}

const spending = (s: World, query: string, as = s.signedIn) => s.get<Spending>(`/api/finance/spending?${query}`, as)

test('spending for a period is its debits, by Account; a card bill payment leaves it unchanged (TXN-31, acceptance 5)', async () => {
  const s = await startWithAlerts()
  const { savings } = await savingsAndCard(s)
  await s.arrives(paid({ amount: '450.00', date: '10-11-26', reference: '100000000302', to: 'MADE-UP STORE' }))
  const november = 'from=2026-11-01&to=2026-11-30'
  const before = await spending(s, november)
  expect(before).toEqual({ currency: 'INR', totalMinor: 45_000, groups: [{ id: savings, name: 'Made-up savings', amountMinor: 45_000 }], unconverted: [], asVisibleToYou: false })
  await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' }))
  expect(await spending(s, november)).toEqual(before)
  // The ₹200 of 5 December is December's.
  expect((await spending(s, 'from=2026-12-01&to=2026-12-31')).totalMinor).toBe(20_000)
})

test("a Transfer is made only by a Member who sees both sides, and to one who sees a side alone it is not there: that side is spending, as visible to them (TXN-18, APP-10)", async () => {
  const s = await startWithAlerts()
  // The Almirah's savings, from Asha's inbox; Ravi's Private card, from his.
  await s.arrives(upi!)
  const [{ id: savings }] = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')).proposed as [{ id: string }]
  await s.app.request(`/api/finance/accounts/${savings}/confirm`, s.signedIn(json('POST', { name: 'Made-up joint savings', ownerId: null, private: false })))
  await s.connect(s.asRavi, 'ravi@example.test')
  await s.arrives(cardPayment!, 'ravi@example.test')
  const [{ id: card }] = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed', s.asRavi)).proposed as [{ id: string }]
  await s.app.request(`/api/finance/accounts/${card}/confirm`, s.asRavi(json('POST', { name: "Made-up Ravi's card", ownerId: s.raviPerson, private: true })))
  const billPaid = paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' })
  const november = 'from=2026-11-01&to=2026-11-30'

  // Asha's inbox: she cannot see the card, so nothing pairs.
  await s.arrives(billPaid)
  expect((await transactionsOf(s, savings)).map((t) => t.transfer)).toEqual([null, null])
  // Ravi's inbox has the same alert: it joins the Transaction, and Ravi, who sees both sides, pairs it.
  await s.arrives(billPaid, 'ravi@example.test')
  const [debit] = (await transactionsOf(s, savings, s.asRavi)).filter((t) => t.amountMinor === 2_875_040)
  expect(debit!.transfer?.otherId).toBe((await transactionsOf(s, card, s.asRavi))[0]!.id)
  expect((await spending(s, november, s.asRavi)).totalMinor).toBe(0)

  // To Asha it is no Transfer, and nothing she is given names the card.
  expect((await transactionsOf(s, savings)).map((t) => t.transfer)).toEqual([null, null])
  const hers = await spending(s, november)
  expect(hers).toMatchObject({ totalMinor: 2_875_040, asVisibleToYou: true })
  expect(JSON.stringify([hers, await transactionsOf(s, savings)])).not.toContain(card)
})

interface Items {
  items: { id: string; kind: string }[]
}

test('two debits and one credit of the same amount: the second debit goes to Review, which pairs the one the Member picks (TXN-18, TXN-20)', async () => {
  const s = await startWithAlerts()
  const { savings, card } = await savingsAndCard(s)
  await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' }))
  await s.arrives(paid({ amount: '28,750.40', date: '23-11-26', reference: '100000000303', to: 'MADE-UP FRIEND' }))
  const [second, first] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 2_875_040)
  const [credit] = await transactionsOf(s, card)
  // The first was the only one when it came, so it paired; the second could be it as well, so nothing is guessed.
  expect(first!.transfer?.otherId).toBe(credit!.id)
  expect(second!.transfer).toBeNull()
  const { items } = await s.get<Items>('/api/review')
  expect(items).toEqual([{ id: expect.any(String), kind: 'finance.transfer' }])
  const view = await s.get<{ candidates: { id: string; accountName: string }[] }>(`/api/finance/review/${items[0]!.id}`)
  expect(view.candidates).toEqual([expect.objectContaining({ id: credit!.id, accountName: 'Made-up card' })])

  // The Member says the second one paid the card: the pair moves, and the first is spending.
  const decided = await s.app.request(`/api/finance/review/${items[0]!.id}`, s.signedIn(json('POST', { transactionId: credit!.id })))
  expect(decided.status).toBe(200)
  const after = await transactionsOf(s, savings)
  expect(after.find((t) => t.id === second!.id)!.transfer?.otherId).toBe(credit!.id)
  expect(after.find((t) => t.id === first!.id)!.transfer).toBeNull()
  expect((await spending(s, 'from=2026-11-01&to=2026-11-30')).totalMinor).toBe(2_875_040)
  expect(await s.get<Items>('/api/review')).toEqual({ items: [] })
})

test('or that it is no Transfer: nothing changes, and the item goes (TXN-21)', async () => {
  const s = await startWithAlerts()
  const { savings } = await savingsAndCard(s)
  await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' }))
  await s.arrives(paid({ amount: '28,750.40', date: '23-11-26', reference: '100000000303', to: 'MADE-UP FRIEND' }))
  const [item] = (await s.get<Items>('/api/review')).items
  expect((await s.app.request(`/api/finance/review/${item!.id}`, s.asRavi(json('POST', { transactionId: null })))).status).toBe(404)
  expect((await s.app.request(`/api/finance/review/${item!.id}`, s.signedIn(json('POST', { transactionId: null })))).status).toBe(200)
  expect((await transactionsOf(s, savings)).filter((t) => t.transfer !== null)).toHaveLength(1)
  expect(await s.get<Items>('/api/review')).toEqual({ items: [] })
  // The same alert again joins its Transaction, and the Member is not asked again (TXN-14).
  await s.arrives({ ...paid({ amount: '28,750.40', date: '23-11-26', reference: '100000000303', to: 'MADE-UP FRIEND' }), messageId: 'made-up-copy' })
  expect(await s.get<Items>('/api/review')).toEqual({ items: [] })
})

const [toClearingCorp] = hdfcNachDebit.fixtures

/** An Account Asha adds by hand (TXN-5). */
async function added(s: World, name: string, kind: string, ownerId: string | null = s.ashaPerson, as = s.signedIn) {
  const res = await s.app.request('/api/finance/accounts', as(json('POST', { name, kind, currency: 'INR', ownerId })))
  const { id }: { id: string } = await res.json()
  return id
}

test("a debit to a clearing corporation is a Transfer into the Spender's investment Account, and absent from spending (TXN-19, acceptance 6)", async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const investments = await added(s, 'Made-up investments', 'investment')
  await s.arrives(toClearingCorp!)
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 5_000_000)
  const [credit] = await transactionsOf(s, investments)
  expect(credit).toMatchObject({ amountMinor: 5_000_000, direction: 'credit', transfer: { otherId: debit!.id } })
  expect((await spending(s, 'from=2026-12-01&to=2026-12-31')).totalMinor).toBe(20_000)
})

test('with no investment Account of the Spender, it is ordinary spending (TXN-21)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  await added(s, "Made-up Ravi's investments", 'investment', s.raviPerson, s.asRavi)
  await s.arrives(toClearingCorp!)
  expect((await transactionsOf(s, savings)).map((t) => t.transfer)).toEqual([null, null])
  expect((await spending(s, 'from=2026-12-01&to=2026-12-31')).totalMinor).toBe(5_020_000)
})

test('with two, the Member picks which one in Review (TXN-19)', async () => {
  const s = await startWithAlerts()
  await confirmed(s, upi!, 'Made-up savings')
  await added(s, 'Made-up investments', 'investment')
  const other = await added(s, 'Made-up other investments', 'investment')
  await s.arrives(toClearingCorp!)
  const [item] = (await s.get<Items>('/api/review')).items
  expect(item!.kind).toBe('finance.transfer')
  const view = await s.get<{ accounts: { id: string; name: string }[] }>(`/api/finance/review/${item!.id}`)
  expect(view.accounts.map((a) => a.name)).toEqual(['Made-up investments', 'Made-up other investments'])
  expect((await s.app.request(`/api/finance/review/${item!.id}`, s.signedIn(json('POST', { accountId: other })))).status).toBe(200)
  expect(await transactionsOf(s, other)).toEqual([expect.objectContaining({ amountMinor: 5_000_000, transfer: expect.objectContaining({ id: expect.any(String) }) })])
  expect((await spending(s, 'from=2026-12-01&to=2026-12-31')).totalMinor).toBe(20_000)
})

test("an EMI is a Transfer into the Spender's loan Account, and absent from spending (TXN-19)", async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const loan = await added(s, 'Made-up home loan', 'loan')
  await s.arrives(paid({ amount: '31,400.00', date: '05-12-26', reference: '100000000304', to: 'MADE-UP BANK HOME LOAN EMI' }))
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 3_140_000)
  expect(await transactionsOf(s, loan)).toEqual([expect.objectContaining({ amountMinor: 3_140_000, direction: 'credit', transfer: expect.objectContaining({ otherId: debit!.id }) })])
  expect((await spending(s, 'from=2026-12-01&to=2026-12-31')).totalMinor).toBe(20_000)
})

/** A made-up Capture from Asha's inbox on HDFC savings ending 9914, routed as the fetch job routes one (CAP-16). */
async function captured(s: World, fields: Record<string, unknown>) {
  const asha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  const id = `made-up-capture-${Math.random()}`
  const all = { ...upi!.fields, ...fields }
  await asha.insert('capture', { id, kind: 'finance.alert.made-up', person_id: s.ashaPerson, private: 1, source: 'gmail', raw_text: 'Made-up alert', fields: JSON.stringify(all) })
  await asha.transaction((write: any) => capturing.route({ id, kind: 'finance.alert.made-up', personId: s.ashaPerson, fields: all }, write))
}

const credited = (amountMinor: number, date: string, from: string, reference: string) => ({ direction: 'credit', amountMinor, date, description: from, reference })

test('a credit from someone the Account has paid before is a refund, and reduces spending in its period (TXN-22, acceptance 7)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  await s.arrives(paid({ amount: '450.00', date: '10-11-26', reference: '100000000302', to: 'MADE-UP STORE' }))
  // The same name, written with other spaces and case, is the same other side.
  await captured(s, credited(15_000, '2026-11-15', 'Made-up  store', '100000000305'))
  // A credit from someone never paid is income, which spending does not count.
  await captured(s, credited(900_000, '2026-11-20', 'MADE-UP EMPLOYER', '100000000306'))
  const november = await spending(s, 'from=2026-11-01&to=2026-11-30')
  expect(november).toMatchObject({ totalMinor: 30_000, groups: [{ id: savings, amountMinor: 30_000 }] })
  const refund = (await transactionsOf(s, savings)).find((t) => t.amountMinor === 15_000)
  const purchase = (await transactionsOf(s, savings)).find((t) => t.amountMinor === 45_000)
  expect(refund).toMatchObject({ refundOf: purchase!.id })
})

test('a Member links two Transactions as a Transfer and unlinks it; a side made for a Transfer goes with it (TXN-20)', async () => {
  const s = await startWithAlerts()
  const { savings, card } = await savingsAndCard(s)
  await s.arrives(paid({ amount: '28,750.00', date: '21-11-26', reference: '100000000301', to: 'MADE-UP FRIEND' }))
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 2_875_000)
  const [credit] = await transactionsOf(s, card)
  const link = (body: unknown, as = s.signedIn) => s.app.request('/api/finance/transfers', as(json('POST', body)))
  expect((await link({ debitId: credit!.id, creditId: debit!.id })).status).toBe(400)
  expect((await link({ debitId: debit!.id, creditId: 'made-up-missing' })).status).toBe(404)
  const linked = await link({ debitId: debit!.id, creditId: credit!.id })
  expect(linked.status).toBe(201)
  const { id }: { id: string } = await linked.json()
  expect((await transactionsOf(s, card))[0]!.transfer).toEqual({ id, otherId: debit!.id })
  expect((await link({ debitId: debit!.id, creditId: credit!.id })).status).toBe(409)
  expect((await spending(s, 'from=2026-11-01&to=2026-11-30')).totalMinor).toBe(0)

  expect((await s.app.request(`/api/finance/transfers/${id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect((await transactionsOf(s, card))[0]!.transfer).toBeNull()
  expect((await spending(s, 'from=2026-11-01&to=2026-11-30')).totalMinor).toBe(2_875_000)
  expect((await s.app.request(`/api/finance/transfers/${id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(404)

  // An SIP's other side was made for its Transfer, from no alert: unlinking it removes that side.
  const investments = await added(s, 'Made-up investments', 'investment')
  await s.arrives(toClearingCorp!)
  const [made] = await transactionsOf(s, investments)
  expect((await s.app.request(`/api/finance/transfers/${made!.transfer!.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect(await transactionsOf(s, investments)).toEqual([])
})

test('a Member links a credit to the purchase it refunds, or unlinks it, and no later Capture changes that (TXN-14, TXN-22)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  await s.arrives(paid({ amount: '450.00', date: '10-11-26', reference: '100000000302', to: 'MADE-UP STORE' }))
  await captured(s, credited(15_000, '2026-11-15', 'MADE-UP STORE ONLINE', '100000000305'))
  const all = await transactionsOf(s, savings)
  const purchase = all.find((t) => t.amountMinor === 45_000)!
  const credit = all.find((t) => t.amountMinor === 15_000)!
  const edit = (id: string, body: unknown) => s.app.request(`/api/finance/transactions/${id}`, s.signedIn(json('PATCH', body)))
  expect((await edit(credit.id, { refundOf: credit.id })).status).toBe(400)
  expect((await edit(credit.id, { refundOf: purchase.id })).status).toBe(200)
  expect((await spending(s, 'from=2026-11-01&to=2026-11-30')).totalMinor).toBe(30_000)
  expect((await edit(credit.id, { refundOf: null })).status).toBe(200)
  expect((await spending(s, 'from=2026-11-01&to=2026-11-30')).totalMinor).toBe(45_000)
})

test("a Transaction on a proposed Account is paired once the Account is confirmed, or attached to one (TXN-8, TXN-18)", async () => {
  for (const how of ['confirmed', 'attached'] as const) {
    const s = await startWithAlerts()
    const savings = await confirmed(s, upi!, 'Made-up savings')
    await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' }))
    const card = how === 'attached' ? await added(s, 'Made-up card', 'credit_card') : undefined
    await s.arrives(cardPayment!)
    const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
    const body = card ? { accountId: card } : { name: 'Made-up card', ownerId: s.ashaPerson, private: false }
    const res = await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(json('POST', body)))
    const { id }: { id: string } = await res.json()
    const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 2_875_040)
    expect((await transactionsOf(s, id))[0]!.transfer?.otherId, how).toBe(debit!.id)
  }
})

test('spending by Spender, for a scope of Persons, which narrows and never widens (TXN-31, APP-8)', async () => {
  const s = await startWithAlerts()
  await confirmed(s, upi!, 'Made-up savings')
  await s.arrives(paid({ amount: '450.00', date: '10-12-26', reference: '100000000302', to: 'MADE-UP STORE' }))
  const store = (await transactionsOf(s, (await s.get<{ accounts: { id: string }[] }>('/api/finance/accounts')).accounts[0]!.id)).find((t) => t.amountMinor === 45_000)!
  await s.app.request(`/api/finance/transactions/${store.id}`, s.signedIn(json('PATCH', { spenderId: s.raviPerson })))
  const december = 'from=2026-12-01&to=2026-12-31&by=spender'
  expect((await spending(s, december)).groups).toEqual([
    { id: s.raviPerson, name: 'Ravi Example', amountMinor: 45_000 },
    { id: s.ashaPerson, name: expect.any(String), amountMinor: 20_000 },
  ])
  expect(await spending(s, `${december}&persons=${s.raviPerson}`)).toMatchObject({ totalMinor: 45_000, groups: [{ id: s.raviPerson }] })
  expect((await spending(s, `${december}&persons=made-up-nobody`)).totalMinor).toBe(0)
  expect((await s.app.request('/api/finance/spending?by=payee', s.signedIn())).status).toBe(400)
})

test('a foreign amount with no exchange rate for its day is listed apart, by currency, and never guessed into the total (TXN-30)', async () => {
  const s = await startWithAlerts()
  await confirmed(s, upi!, 'Made-up savings')
  await captured(s, { amountMinor: 1_250, currency: 'USD', date: '2026-12-08', reference: '100000000307' })
  expect(await spending(s, 'from=2026-12-01&to=2026-12-31')).toMatchObject({ currency: 'INR', totalMinor: 20_000, unconverted: [{ currency: 'USD', amountMinor: 1_250 }] })
})
