import { madeUpHdfcStatement } from './statements/hdfc-savings.ts'
import { madeUpPdf } from '../../core/documents/made-up-pdf.ts'
import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'
import { hdfcNachDebit } from './parsers/hdfc-nach-debit.ts'
import { absorb } from './merging.ts'
import { capturing } from './proposed.ts'
import type { FinanceTables } from './schema/tables.ts'
import { iciciCardPayment } from './parsers/icici-card-payment.ts'

// Transfers between the Almirah's own Accounts, refunds, and the spending total: TXN-18 to TXN-22, TXN-29 to TXN-31.

type World = Awaited<ReturnType<typeof startWithAlerts>>

interface Transaction {
  id: string
  amountMinor: number
  direction: 'debit' | 'credit'
  transfer: { id: string; otherId: string | null; toAccountId: string } | null
  captures: string[]
  refundOf: string | null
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
  expect(debit!.transfer).toEqual({ id: expect.any(String), otherId: credit!.id, toAccountId: card })
  expect(credit!.transfer).toEqual({ id: debit!.transfer!.id, otherId: debit!.id, toAccountId: card })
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
  const november = 'month=2026-11'
  const before = await spending(s, november)
  expect(before).toEqual({ month: '2026-11', from: '2026-11-01', to: '2026-11-30', currency: 'INR', totalMinor: 45_000, groups: [{ id: savings, name: 'Made-up savings', amountMinor: 45_000 }], unconverted: [], asVisibleToYou: false })
  await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' }))
  expect(await spending(s, november)).toEqual(before)
  // The ₹200 of 5 December is December's.
  expect((await spending(s, 'month=2026-12')).totalMinor).toBe(20_000)
})

test("a Transfer is made only by a Member who sees both sides, and to one who sees a side alone it is not there: that side is spending, as visible to them (TXN-18, APP-10)", async () => {
  const s = await startWithAlerts()
  // The Almirah's savings, from Asha's inbox; Ravi's Private card, from his.
  await s.arrives(upi!)
  const savings = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')).proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${savings}/confirm`, s.signedIn(json('POST', { name: 'Made-up joint savings', ownerId: null, private: false })))
  await s.connect(s.asRavi, 'ravi@example.test')
  await s.arrives(cardPayment!, 'ravi@example.test')
  const card = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed', s.asRavi)).proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${card}/confirm`, s.asRavi(json('POST', { name: "Made-up Ravi's card", ownerId: s.raviPerson, private: true })))
  const billPaid = paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' })
  const november = 'month=2026-11'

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
/** The Review items these tests are about. A payment to a person also asks what it was for (CAT-13): payee-questions.test.ts tests that. */
const reviewOf = async (s: World, as: World['signedIn'] = s.signedIn): Promise<Items> => ({ items: (await s.get<Items>('/api/review', as)).items.filter((item) => item.kind !== 'finance.payee-question') })

test('two debits and one credit of the same amount: the pair the rule made is reopened, and Review pairs the one the Member picks (TXN-18, TXN-20, finding 3)', async () => {
  const s = await startWithAlerts()
  const { savings, card } = await savingsAndCard(s)
  await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' }))
  await s.arrives(paid({ amount: '28,750.40', date: '23-11-26', reference: '100000000303', to: 'MADE-UP FRIEND' }))
  const [second, first] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 2_875_040)
  const [credit] = await transactionsOf(s, card)
  // The first was the only one when it came, so it paired; the second could be it as well, so that pair is undone and
  // nothing is guessed: the one Review asks about stays out of spending until the Member says (#49 review findings 5 to 7).
  expect(first!.transfer).toBeNull()
  expect(second!.transfer).toBeNull()
  expect((await spending(s, 'month=2026-11')).totalMinor).toBe(2_875_040)
  const { items } = await reviewOf(s)
  expect(items).toEqual([{ id: expect.any(String), kind: 'finance.transfer' }])
  const view = await s.get<{ candidates: { id: string; accountName: string }[] }>(`/api/finance/review/${items[0]!.id}`)
  expect(view.candidates).toEqual([expect.objectContaining({ id: credit!.id, accountName: 'Made-up card' })])

  // The Member says the second one paid the card: the pair moves, and the first is spending.
  const decided = await s.app.request(`/api/finance/review/${items[0]!.id}`, s.signedIn(json('POST', { transactionId: credit!.id })))
  expect(decided.status).toBe(200)
  const after = await transactionsOf(s, savings)
  expect(after.find((t) => t.id === second!.id)!.transfer?.otherId).toBe(credit!.id)
  expect(after.find((t) => t.id === first!.id)!.transfer).toBeNull()
  expect((await spending(s, 'month=2026-11')).totalMinor).toBe(2_875_040)
  expect(await reviewOf(s)).toEqual({ items: [] })
})

test('or that it is no Transfer: nothing changes, and the item goes (TXN-21)', async () => {
  const s = await startWithAlerts()
  const { savings } = await savingsAndCard(s)
  await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' }))
  await s.arrives(paid({ amount: '28,750.40', date: '23-11-26', reference: '100000000303', to: 'MADE-UP FRIEND' }))
  const [item] = (await reviewOf(s)).items
  expect((await s.app.request(`/api/finance/review/${item!.id}`, s.asRavi(json('POST', { transactionId: null })))).status).toBe(404)
  expect((await s.app.request(`/api/finance/review/${item!.id}`, s.signedIn(json('POST', { transactionId: null })))).status).toBe(200)
  expect((await transactionsOf(s, savings)).filter((t) => t.transfer !== null)).toHaveLength(1)
  expect(await reviewOf(s)).toEqual({ items: [] })
  // The same alert again joins its Transaction, and the Member is not asked again (TXN-14).
  await s.arrives({ ...paid({ amount: '28,750.40', date: '23-11-26', reference: '100000000303', to: 'MADE-UP FRIEND' }), messageId: 'made-up-copy' })
  expect(await reviewOf(s)).toEqual({ items: [] })
})

const [toClearingCorp] = hdfcNachDebit.fixtures

/** An Account Asha adds by hand (TXN-5). */
async function added(s: World, name: string, kind: string, ownerId: string | null = s.ashaPerson, as = s.signedIn) {
  const res = await s.app.request('/api/finance/accounts', as(json('POST', { name, kind, currency: 'INR', ownerId })))
  const { id }: { id: string } = await res.json()
  return id
}

test("a debit to a clearing corporation is a one-sided Transfer into the Spender's investment Account, and absent from spending (TXN-19, acceptance 6)", async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const investments = await added(s, 'Made-up investments', 'investment')
  await s.arrives(toClearingCorp!)
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 5_000_000)
  expect(debit!.transfer).toEqual({ id: expect.any(String), otherId: null, toAccountId: investments })
  // No Transaction is made from no alert: the investment Account's holdings come from its CAS (ADR 0003).
  expect(await transactionsOf(s, investments)).toEqual([])
  expect((await spending(s, 'month=2026-12')).totalMinor).toBe(20_000)
})

/** Gives an Account an institution and an identifier, as no screen does yet, so a made-up Capture can name it. */
async function named(s: World, accountId: string, value: string) {
  await s.app.request(`/api/finance/accounts/${accountId}`, s.signedIn(json('PATCH', { institution: 'HDFC Bank' })))
  await s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] }).insert('account_identifier', { id: `made-up-${value}`, account_id: accountId, type: 'account', value })
}

test('a real credit that arrives later in the Account a one-sided Transfer went into becomes its credit side (TXN-18)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const investments = await added(s, 'Made-up investments', 'investment')
  await named(s, investments, '7788')
  await s.arrives(toClearingCorp!)
  await captured(s, { identifier: { type: 'account', value: '7788' }, direction: 'credit', amountMinor: 5_000_000, date: '2026-12-08', description: 'SAMPLE CLEARING CORP', reference: '100000000308' })
  const [credit] = await transactionsOf(s, investments)
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 5_000_000)
  expect(credit!.transfer).toEqual({ id: debit!.transfer!.id, otherId: debit!.id, toAccountId: investments })
  expect((await spending(s, 'month=2026-12')).totalMinor).toBe(20_000)
})

test("a one-sided Transfer from a Private Account into a shared one tells someone who sees only the shared one nothing (TXN-18, finding 1)", async () => {
  const s = await startWithAlerts()
  await s.arrives(upi!)
  const savings = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')).proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${savings}/confirm`, s.signedIn(json('POST', { name: 'Made-up Private savings', ownerId: s.ashaPerson, private: true })))
  const loan = await added(s, 'Made-up home loan', 'loan')
  await s.arrives(paid({ amount: '31,400.00', date: '05-12-26', reference: '100000000304', to: 'MADE-UP BANK EMI' }))
  expect((await transactionsOf(s, savings)).find((t) => t.amountMinor === 3_140_000)!.transfer).toMatchObject({ otherId: null, toAccountId: loan })
  // Ravi sees the loan, and nothing of the payment into it.
  expect(await transactionsOf(s, loan, s.asRavi)).toEqual([])
  expect(await s.seen(s.raviPerson, 'transfer')).toEqual([])
})

test('with no investment Account of the Spender, it is ordinary spending (TXN-21)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  await added(s, "Made-up Ravi's investments", 'investment', s.raviPerson, s.asRavi)
  await s.arrives(toClearingCorp!)
  expect((await transactionsOf(s, savings)).map((t) => t.transfer)).toEqual([null, null])
  expect((await spending(s, 'month=2026-12')).totalMinor).toBe(5_020_000)
})

test('with two, the Member picks which one in Review (TXN-19)', async () => {
  const s = await startWithAlerts()
  await confirmed(s, upi!, 'Made-up savings')
  await added(s, 'Made-up investments', 'investment')
  const other = await added(s, 'Made-up other investments', 'investment')
  await s.arrives(toClearingCorp!)
  const [item] = (await reviewOf(s)).items
  expect(item!.kind).toBe('finance.transfer')
  const view = await s.get<{ accounts: { id: string; name: string }[] }>(`/api/finance/review/${item!.id}`)
  expect(view.accounts.map((a) => a.name)).toEqual(['Made-up investments', 'Made-up other investments'])
  expect((await s.app.request(`/api/finance/review/${item!.id}`, s.signedIn(json('POST', { accountId: other })))).status).toBe(200)
  expect(await transactionsOf(s, other)).toEqual([])
  expect((await s.seen(s.ashaPerson, 'transfer')).map((t) => String(t.to_account_id))).toEqual([other])
  expect((await spending(s, 'month=2026-12')).totalMinor).toBe(20_000)
})

test("an EMI is a one-sided Transfer into the Spender's loan Account, and absent from spending (TXN-19)", async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const loan = await added(s, 'Made-up home loan', 'loan')
  // The other side names an EMI and nothing else the patterns know (finding 15).
  await s.arrives(paid({ amount: '31,400.00', date: '05-12-26', reference: '100000000304', to: 'MADE-UP BANK EMI' }))
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 3_140_000)
  expect(debit!.transfer).toEqual({ id: expect.any(String), otherId: null, toAccountId: loan })
  expect(await transactionsOf(s, loan)).toEqual([])
  expect((await spending(s, 'month=2026-12')).totalMinor).toBe(20_000)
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
  const november = await spending(s, 'month=2026-11')
  expect(november).toMatchObject({ totalMinor: 30_000, groups: [{ id: savings, amountMinor: 30_000 }] })
  const refund = (await transactionsOf(s, savings)).find((t) => t.amountMinor === 15_000)
  const purchase = (await transactionsOf(s, savings)).find((t) => t.amountMinor === 45_000)
  expect(refund).toMatchObject({ refundOf: purchase!.id })
})

test('a Member links two Transactions as a Transfer and unlinks it; unlinking never deletes a Transaction (TXN-20)', async () => {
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
  expect((await transactionsOf(s, card))[0]!.transfer).toEqual({ id, otherId: debit!.id, toAccountId: card })
  expect((await link({ debitId: debit!.id, creditId: credit!.id })).status).toBe(409)
  expect((await spending(s, 'month=2026-11')).totalMinor).toBe(0)

  expect((await s.app.request(`/api/finance/transfers/${id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect((await transactionsOf(s, card))[0]!.transfer).toBeNull()
  expect((await spending(s, 'month=2026-11')).totalMinor).toBe(2_875_000)
  expect((await s.app.request(`/api/finance/transfers/${id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(404)

  // A credit whose Capture is gone (its Member left) is a real Transaction still: unlinking keeps it (finding 2).
  const again = await link({ debitId: debit!.id, creditId: credit!.id })
  const { id: relinked }: { id: string } = await again.json()
  const finance: Kysely<any> = s.db // Finance's tables are not in the core's type
  await finance.deleteFrom('transaction_capture').where('transaction_id', '=', credit!.id).execute()
  expect((await s.app.request(`/api/finance/transfers/${relinked}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect((await transactionsOf(s, card)).map((t) => t.id)).toEqual([credit!.id])

  // A one-sided Transfer, unlinked, leaves its debit and makes or deletes nothing.
  const investments = await added(s, 'Made-up investments', 'investment')
  await s.arrives(toClearingCorp!)
  const sip = (await transactionsOf(s, savings)).find((t) => t.amountMinor === 5_000_000)!
  expect((await s.app.request(`/api/finance/transfers/${sip.transfer!.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect((await transactionsOf(s, savings)).find((t) => t.id === sip.id)!.transfer).toBeNull()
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
  expect((await spending(s, 'month=2026-11')).totalMinor).toBe(30_000)
  expect((await edit(credit.id, { refundOf: null })).status).toBe(200)
  expect((await spending(s, 'month=2026-11')).totalMinor).toBe(45_000)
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
  const december = 'month=2026-12&by=spender'
  expect((await spending(s, december)).groups).toEqual([
    { id: s.raviPerson, name: 'Ravi Example', amountMinor: 45_000 },
    { id: s.ashaPerson, name: expect.any(String), amountMinor: 20_000 },
  ])
  expect(await spending(s, `${december}&persons=${s.raviPerson}`)).toMatchObject({ totalMinor: 45_000, groups: [{ id: s.raviPerson }] })
  expect((await spending(s, `${december}&persons=made-up-nobody`)).totalMinor).toBe(0)
  expect((await s.app.request('/api/finance/spending?by=merchant', s.signedIn())).status).toBe(400)
})

test('a foreign amount with no exchange rate for its day is listed apart, by currency, and never guessed into the total (TXN-30)', async () => {
  const s = await startWithAlerts()
  await confirmed(s, upi!, 'Made-up savings')
  await captured(s, { amountMinor: 1_250, currency: 'USD', date: '2026-12-08', reference: '100000000307' })
  expect(await spending(s, 'month=2026-12')).toMatchObject({ currency: 'INR', totalMinor: 20_000, unconverted: [{ currency: 'USD', amountMinor: 1_250 }] })
})

/** An Account of Asha's that a made-up Capture can name, as HDFC Bank account `value`. */
async function another(s: World, name: string, kind: string, value: string, ownerId: string | null = s.ashaPerson) {
  const id = await added(s, name, kind, ownerId)
  await named(s, id, value)
  return id
}

test("a debit and a credit that match only by amount and date are not paired: Review asks 'Is this a Transfer?', and the Member says yes (TXN-18, finding 3)", async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const wallet = await another(s, 'Made-up wallet', 'wallet', '7701')
  await s.arrives(paid({ amount: '5,000.00', date: '10-11-26', reference: '100000000309', to: 'MADE-UP SHOP' }))
  await captured(s, { identifier: { type: 'account', value: '7701' }, direction: 'credit', amountMinor: 500_000, date: '2026-11-11', description: 'MADE-UP SENDER', reference: '100000000310' })
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 500_000)
  const [credit] = await transactionsOf(s, wallet)
  expect([debit!.transfer, credit!.transfer]).toEqual([null, null])
  const { items } = await reviewOf(s)
  expect(items.map((item) => item.kind)).toEqual(['finance.transfer'])
  expect((await s.app.request(`/api/finance/review/${items[0]!.id}`, s.signedIn(json('POST', { transactionId: debit!.id })))).status).toBe(200)
  expect((await transactionsOf(s, wallet))[0]!.transfer).toMatchObject({ otherId: debit!.id })
})

test('a debit whose alert names the other Account by its identifier pairs by itself (TXN-18, finding 3)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const wallet = await another(s, 'Made-up wallet', 'wallet', '7701')
  await s.arrives(paid({ amount: '5,000.00', date: '10-11-26', reference: '100000000309', to: 'WALLET TOPUP 7701' }))
  await captured(s, { identifier: { type: 'account', value: '7701' }, direction: 'credit', amountMinor: 500_000, date: '2026-11-11', description: 'MADE-UP SENDER', reference: '100000000310' })
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 500_000)
  expect((await transactionsOf(s, wallet))[0]!.transfer).toMatchObject({ otherId: debit!.id })
  expect(await reviewOf(s)).toEqual({ items: [] })
})

test("Ravi's salary and Asha's purchase of the same amount, on two Members' Accounts, are never paired, nor offered as a pair (TXN-18, finding 3)", async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const ravis = await added(s, "Made-up Ravi's salary account", 'savings', s.raviPerson, s.asRavi)
  await s.app.request(`/api/finance/accounts/${ravis}`, s.asRavi(json('PATCH', { institution: 'HDFC Bank' })))
  await s.visibility.scoped<any>({ personId: s.raviPerson, role: 'full', guardianOf: [] }).insert('account_identifier', { id: 'made-up-7702', account_id: ravis, type: 'account', value: '7702' })
  await s.arrives(paid({ amount: '50,000.00', date: '10-11-26', reference: '100000000311', to: 'RAVI EXAMPLE' }))
  // His salary, as a made-up Capture from his inbox.
  const asRavi = s.visibility.scoped<any>({ personId: s.raviPerson, role: 'full', guardianOf: [] })
  const fields = { ...upi!.fields, identifier: { type: 'account' as const, value: '7702' }, direction: 'credit' as const, amountMinor: 5_000_000, date: '2026-11-10', description: 'MADE-UP EMPLOYER', reference: '100000000312' }
  await asRavi.insert('capture', { id: 'made-up-salary', kind: 'finance.alert.made-up', person_id: s.raviPerson, private: 1, source: 'gmail', raw_text: 'Made-up alert', fields: JSON.stringify(fields) })
  await asRavi.transaction((write: any) => capturing.route({ id: 'made-up-salary', kind: 'finance.alert.made-up', personId: s.raviPerson, fields }, write))
  expect((await transactionsOf(s, savings)).find((t) => t.amountMinor === 5_000_000)!.transfer).toBeNull()
  expect((await transactionsOf(s, ravis, s.asRavi))[0]!.transfer).toBeNull()
  expect([await reviewOf(s), await reviewOf(s, s.asRavi)]).toEqual([{ items: [] }, { items: [] }])
  expect((await spending(s, 'month=2026-11')).totalMinor).toBe(5_000_000)
})

test('after a Member unlinks a pair, a new credit of the same amount does not claim the debit (TXN-14, finding 4)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const wallet = await another(s, 'Made-up wallet', 'wallet', '7701')
  await s.arrives(paid({ amount: '5,000.00', date: '10-11-26', reference: '100000000309', to: 'WALLET TOPUP 7701' }))
  await captured(s, { identifier: { type: 'account', value: '7701' }, direction: 'credit', amountMinor: 500_000, date: '2026-11-11', description: 'MADE-UP SENDER', reference: '100000000310' })
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 500_000)
  await s.app.request(`/api/finance/transfers/${debit!.transfer!.id}`, s.signedIn({ method: 'DELETE' }))
  // Another credit into the wallet, a day later, for the same amount: the debit the Member unlinked is not its other side.
  await captured(s, { identifier: { type: 'account', value: '7701' }, direction: 'credit', amountMinor: 500_000, date: '2026-11-12', description: 'MADE-UP SENDER', reference: '100000000313' })
  const credits = await transactionsOf(s, wallet)
  expect(credits).toHaveLength(2)
  expect(credits.map((t) => t.transfer)).toEqual([null, null])
  expect(await reviewOf(s)).toEqual({ items: [] })
})

test("a Member's answer in Review is theirs as a link by hand is: unlinked later, the rule does not pair it again (TXN-14, finding 4)", async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  const wallet = await another(s, 'Made-up wallet', 'wallet', '7701')
  await s.arrives(paid({ amount: '5,000.00', date: '10-11-26', reference: '100000000309', to: 'MADE-UP SHOP' }))
  await captured(s, { identifier: { type: 'account', value: '7701' }, direction: 'credit', amountMinor: 500_000, date: '2026-11-11', description: 'MADE-UP SENDER', reference: '100000000310' })
  const [item] = (await reviewOf(s)).items
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 500_000)
  await s.app.request(`/api/finance/review/${item!.id}`, s.signedIn(json('POST', { transactionId: debit!.id })))
  const [credit] = await transactionsOf(s, wallet)
  await s.app.request(`/api/finance/transfers/${credit!.transfer!.id}`, s.signedIn({ method: 'DELETE' }))
  // The same credit alert again joins its Transaction; nothing pairs or asks.
  await captured(s, { identifier: { type: 'account', value: '7701' }, direction: 'credit', amountMinor: 500_000, date: '2026-11-11', description: 'MADE-UP SENDER', reference: '100000000310' })
  expect((await transactionsOf(s, wallet)).map((t) => t.transfer)).toEqual([null])
  expect(await reviewOf(s)).toEqual({ items: [] })
})

test("linking by hand is refused, in the same words, when another Member's hidden Transfer could hold a side, whether or not one does (TXN-20, finding 5)", async () => {
  const s = await startWithAlerts()
  // The Almirah's card, and Ravi's Private savings, which Asha cannot see.
  await s.arrives(upi!)
  const savings = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')).proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${savings}/confirm`, s.signedIn(json('POST', { name: 'Made-up savings', ownerId: s.ashaPerson, private: false })))
  await s.arrives(cardPayment!)
  const card = (await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')).proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${card}/confirm`, s.signedIn(json('POST', { name: 'Made-up family card', ownerId: null, private: false })))
  const ravis = await added(s, "Made-up Ravi's savings", 'savings', s.raviPerson, s.asRavi)
  await s.app.request(`/api/finance/accounts/${ravis}`, s.asRavi(json('PATCH', { private: true })))
  await s.arrives(paid({ amount: '28,750.00', date: '21-11-26', reference: '100000000301', to: 'MADE-UP FRIEND' }))
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 2_875_000)
  const [credit] = await transactionsOf(s, card)
  const asks = async () => {
    const res = await s.app.request('/api/finance/transfers', s.signedIn(json('POST', { debitId: debit!.id, creditId: credit!.id })))
    return { status: res.status, body: await res.json() }
  }
  const free = await asks()
  expect(free.status).toBe(403)
  // Ravi pays the card from his Private savings and links the two; Asha is told exactly what she was told before.
  const asRavi = s.visibility.scoped<any>({ personId: s.raviPerson, role: 'full', guardianOf: [] })
  await asRavi.insert('transaction', { id: 'made-up-ravis-payment', account_id: ravis, on_date: '2026-11-22', amount_minor: 2_875_040, currency: 'INR', direction: 'debit', status: 'provisional' })
  expect((await s.app.request('/api/finance/transfers', s.asRavi(json('POST', { debitId: 'made-up-ravis-payment', creditId: credit!.id })))).status).toBe(201)
  expect(await asks()).toEqual(free)
  // Between her own Accounts she may link.
  const wallet = await added(s, 'Made-up wallet', 'wallet')
  const asAsha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  await asAsha.insert('transaction', { id: 'made-up-top-up-2', account_id: wallet, on_date: '2026-11-21', amount_minor: 2_875_000, currency: 'INR', direction: 'credit', status: 'provisional' })
  expect((await s.app.request('/api/finance/transfers', s.signedIn(json('POST', { debitId: debit!.id, creditId: 'made-up-top-up-2' })))).status).toBe(201)
})

test('undoing a merge that moves a Transaction out of the three days undoes the pair the rule made on it, and the sides are classified again (TXN-15, TXN-18, finding 7)', async () => {
  const s = await startWithAlerts()
  const { savings, card } = await savingsAndCard(s)
  // Two alerts of one card payment, three days apart, with one reference: one Transaction, dated the first, paired with the card's credit of the 22nd.
  await captured(s, { amountMinor: 2_875_040, date: '2026-11-24', description: 'ICICI CARD PAYMENT', reference: '100000000320' })
  await captured(s, { amountMinor: 2_875_040, date: '2026-11-27', description: 'ICICI CARD PAYMENT', reference: '100000000320' })
  const [merged] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 2_875_040)
  expect(merged!.transfer).not.toBeNull()
  // The 24th's alert leaves; what stays is dated the 27th, five days after the credit.
  const res = await s.app.request(`/api/finance/transactions/${merged!.id}/unmerge`, s.signedIn(json('POST', { captureId: merged!.captures[0] })))
  const { id: split }: { id: string } = await res.json()
  const after = await transactionsOf(s, savings)
  expect(after.find((t) => t.id === merged!.id)!.transfer).toBeNull()
  expect(after.find((t) => t.id === split)!.transfer?.otherId).toBe((await transactionsOf(s, card))[0]!.id)
  expect((await spending(s, 'month=2026-11')).totalMinor).toBe(2_875_040)
})

test('a suspected duplicate the Member says is a payment of its own is classified as any new Transaction is (TXN-12, TXN-18, finding 8)', async () => {
  const s = await startWithAlerts()
  await savingsAndCard(s)
  await captured(s, { amountMinor: 2_875_040, date: '2026-11-21', description: 'MADE-UP SHOP', reference: '100000000321' })
  // The card payment's alert has no reference, so it may be the shop's payment: a suspected duplicate.
  await captured(s, { amountMinor: 2_875_040, date: '2026-11-21', description: 'ICICI CARD PAYMENT', reference: null })
  const [duplicate] = (await reviewOf(s)).items
  expect(duplicate!.kind).toBe('finance.duplicate')
  expect((await s.app.request(`/api/finance/review/${duplicate!.id}`, s.signedIn(json('POST', { transactionId: null })))).status).toBe(200)
  // Two debits could be the card's credit now: Review asks, and the Capture waits for it.
  expect((await reviewOf(s)).items.map((item) => item.kind)).toEqual(['finance.transfer'])
  const captures = await s.seen(s.ashaPerson, 'capture')
  expect(captures.filter((capture) => capture.status === 'review')).toHaveLength(1)
})

test("a refund that arrives while its Account is proposed is recognised when the Account is confirmed (TXN-8, TXN-22, finding 8)", async () => {
  const s = await startWithAlerts()
  await s.arrives(paid({ amount: '450.00', date: '10-11-26', reference: '100000000302', to: 'MADE-UP STORE' }))
  await captured(s, credited(15_000, '2026-11-15', 'MADE-UP STORE', '100000000305'))
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(json('POST', { name: 'Made-up savings', ownerId: s.ashaPerson, private: false })))
  const all = await transactionsOf(s, proposed[0]!.id)
  expect(all.find((t) => t.amountMinor === 15_000)).toMatchObject({ refundOf: all.find((t) => t.amountMinor === 45_000)!.id })
})

test('a credit is a refund by itself only within 90 days of a payment to the same name on its Account, for no more than it; else Review asks (TXN-22, finding 9)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  await s.arrives(paid({ amount: '500.00', date: '10-11-26', reference: '100000000302', to: 'MADE-UP STORE' }))
  // ₹5,000 from a party with the same name is more than was paid it: it may be income.
  await captured(s, credited(500_000, '2026-11-15', 'MADE-UP STORE', '100000000305'))
  expect((await spending(s, 'month=2026-11')).totalMinor).toBe(50_000)
  const [item] = (await reviewOf(s)).items
  expect(item!.kind).toBe('finance.refund')
  const purchase = (await transactionsOf(s, savings)).find((t) => t.amountMinor === 50_000)!
  const view = await s.get<{ candidates: { id: string }[] }>(`/api/finance/review/${item!.id}`)
  expect(view.candidates.map((c) => c.id)).toEqual([purchase.id])
  // The Member says it is no refund: it stays income, and is not asked again.
  expect((await s.app.request(`/api/finance/review/${item!.id}`, s.signedIn(json('POST', { transactionId: null })))).status).toBe(200)
  expect((await spending(s, 'month=2026-11')).totalMinor).toBe(50_000)
  // ₹100 from it four months on is too long after to be sure: Review asks, and the Member says it is the refund.
  await captured(s, credited(10_000, '2027-03-20', 'MADE-UP STORE', '100000000306'))
  const [later] = (await reviewOf(s)).items
  expect(later!.kind).toBe('finance.refund')
  expect((await s.app.request(`/api/finance/review/${later!.id}`, s.signedIn(json('POST', { transactionId: purchase.id })))).status).toBe(200)
  expect((await spending(s, 'month=2027-03')).totalMinor).toBe(-10_000)
})

test('a payment that was a Transfer is no purchase: a credit from the same name is not its refund (TXN-22, finding 9)', async () => {
  const s = await startWithAlerts()
  const { savings } = await savingsAndCard(s)
  await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' }))
  await captured(s, credited(10_000, '2026-11-25', 'ICICI CARD PAYMENT', '100000000307'))
  expect((await transactionsOf(s, savings)).find((t) => t.amountMinor === 10_000)!).toMatchObject({ refundOf: null })
  expect(await reviewOf(s)).toEqual({ items: [] })
})

test("a refund counts against the Spender of the purchase it refunds, in the refund's own period (TXN-22, TXN-31, finding 10)", async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  await s.arrives(paid({ amount: '450.00', date: '28-11-26', reference: '100000000302', to: 'MADE-UP STORE' }))
  const purchase = (await transactionsOf(s, savings)).find((t) => t.amountMinor === 45_000)!
  await s.app.request(`/api/finance/transactions/${purchase.id}`, s.signedIn(json('PATCH', { spenderId: s.raviPerson })))
  // The refund comes in Asha's inbox, in December.
  await captured(s, credited(15_000, '2026-12-02', 'MADE-UP STORE', '100000000305'))
  const december = await spending(s, 'month=2026-12&by=spender')
  expect(december.groups).toEqual([
    { id: s.ashaPerson, name: expect.any(String), amountMinor: 20_000 },
    { id: s.raviPerson, name: 'Ravi Example', amountMinor: -15_000 },
  ])
  expect((await spending(s, `month=2026-12&persons=${s.ashaPerson}`)).totalMinor).toBe(20_000)
})

test('when a purchase is merged into another, its refund refunds the one that stays (TXN-22, finding 10)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  await s.arrives(paid({ amount: '450.00', date: '10-11-26', reference: '100000000302', to: 'MADE-UP STORE' }))
  await captured(s, credited(15_000, '2026-11-15', 'MADE-UP STORE', '100000000305'))
  const all = await transactionsOf(s, savings)
  const [from, refund] = [all.find((t) => t.amountMinor === 45_000)!, all.find((t) => t.amountMinor === 15_000)!]
  const asha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  await asha.insert('transaction', { id: 'made-up-stays', account_id: savings, on_date: '2026-11-10', amount_minor: 45_000, currency: 'INR', direction: 'debit', description: 'MADE-UP STORE', status: 'provisional' })
  await asha.transaction(async (write: any) => {
    const whole = (id: string) => write.selectFrom('transaction').select(['id', 'reference', 'spender_id', 'notes', 'refund_of', 'member_set']).where('id', '=', id).executeTakeFirstOrThrow()
    await absorb(write, await whole(from.id), await whole('made-up-stays'))
  })
  expect((await transactionsOf(s, savings)).find((t) => t.id === refund.id)).toMatchObject({ refundOf: 'made-up-stays' })
})

test("this month is the Almirah's own: at 00:30 on 1 December in Kolkata it is December, though UTC still says November (OPS-6, finding 11)", async () => {
  const s = await startWithAlerts()
  await confirmed(s, upi!, 'Made-up savings')
  await captured(s, { amountMinor: 30_000, date: '2026-12-01', description: 'MADE-UP CAFE', reference: '100000000314' })
  s.clock.now = Date.parse('2026-11-30T19:00:00Z')
  expect(await spending(s, '')).toMatchObject({ month: '2026-12', from: '2026-12-01', to: '2026-12-31', totalMinor: 50_000 })
  expect(await spending(s, 'month=2026-11')).toMatchObject({ month: '2026-11', from: '2026-11-01', to: '2026-11-30', totalMinor: 0 })
})

test("net worth for a scope of Persons counts their Accounts only, as Home's chips ask (APP-8, finding 13)", async () => {
  const s = await startWithAlerts()
  for (const [name, ownerId, as] of [['Made-up Asha cash', s.ashaPerson, s.signedIn], ['Made-up Ravi cash', s.raviPerson, s.asRavi]] as const) {
    await s.app.request('/api/finance/accounts', as(json('POST', { name, kind: 'cash', currency: 'INR', ownerId, balanceMinor: ownerId === s.ashaPerson ? 1_000 : 2_000 })))
  }
  const worth = async (query: string) => (await s.get<{ totalMinor: number }>(`/api/finance/net-worth${query}`)).totalMinor
  expect(await worth('')).toBe(3_000)
  expect(await worth(`?persons=${s.raviPerson}`)).toBe(2_000)
})

/** Asha uploads a made-up HDFC statement for the savings Account ending 9914, and the statement job reads it. */
async function statementArrives(s: World, rows: Parameters<typeof madeUpHdfcStatement>[4]) {
  const form = new FormData()
  form.set('file', new File([new Uint8Array(await madeUpPdf(madeUpHdfcStatement('50100000009914', '01/11/2026', '30/11/2026', 100_000_00, rows, 10)))], 'statement.pdf', { type: 'application/pdf' }))
  form.set('private', 'false')
  expect((await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))).status).toBe(201)
  s.clock.now += 5 * 60_000
  for (let i = 0; i < 5; i++) await s.jobs.tick()
}

test('a statement that moves a payment\'s day past the Transfer window undoes the Transfer the rule made on it (TXN-13, TXN-18, #48 review finding 7)', async () => {
  const s = await startWithAlerts()
  const { savings } = await savingsAndCard(s)
  await s.arrives(paid({ amount: '28,750.40', date: '21-11-26', reference: '100000000301', to: 'ICICI CARD PAYMENT' }))
  // The bank booked it on 18 November, four days before the card received it.
  await statementArrives(s, [{ date: '18/11/2026', narration: ['ICICI CARD PAYMENT', 'Value Dt 18/11/2026 Ref 100000000301'], minor: 28_750_40, out: true }])
  const [debit] = (await transactionsOf(s, savings)).filter((t) => t.amountMinor === 2_875_040)
  expect(debit).toMatchObject({ date: '2026-11-18', status: 'confirmed', transfer: null })
})

test('a statement that moves a refund before the purchase it refunded undoes the refund code made (TXN-13, TXN-22, #48 review finding 7)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  await s.arrives(paid({ amount: '450.00', date: '10-11-26', reference: '100000000302', to: 'MADE-UP STORE' }))
  await captured(s, credited(15_000, '2026-11-15', 'MADE-UP STORE', '100000000305'))
  const refunded = (await transactionsOf(s, savings)).find((t) => t.amountMinor === 15_000)
  expect(refunded?.refundOf).not.toBeNull()
  await statementArrives(s, [
    { date: '12/11/2026', narration: ['MADE-UP STORE REFUND', 'Value Dt 12/11/2026 Ref 100000000305'], minor: 150_00, out: false },
    { date: '13/11/2026', narration: ['MADE-UP STORE', 'Value Dt 13/11/2026 Ref 100000000302'], minor: 450_00, out: true },
  ])
  expect((await transactionsOf(s, savings)).find((t) => t.amountMinor === 15_000)).toMatchObject({ date: '2026-11-12', status: 'confirmed', refundOf: null })
})

test('a debit waiting on "Is this a Transfer?" is out of every Member\'s spending, not only of the one the question is held for, when both sides are seen alike (final review, privacy 6)', async () => {
  const s = await startWithAlerts()
  const savings = await confirmed(s, upi!, 'Made-up savings')
  await another(s, 'Made-up wallet', 'wallet', '7701')
  await s.arrives(paid({ amount: '5,000.00', date: '10-11-26', reference: '100000000309', to: 'MADE-UP SHOP' }))
  await captured(s, { identifier: { type: 'account', value: '7701' }, direction: 'credit', amountMinor: 500_000, date: '2026-11-11', description: 'MADE-UP SENDER', reference: '100000000310' })
  expect((await reviewOf(s)).items.map((item) => item.kind)).toEqual(['finance.transfer'])
  // The question is Asha's; Ravi sees both Accounts but not it.
  expect((await reviewOf(s, s.asRavi)).items).toEqual([])
  const november = 'month=2026-11'
  expect((await spending(s, november)).groups).toEqual([])
  expect((await spending(s, november, s.asRavi)).groups).toEqual([])
  expect((await transactionsOf(s, savings, s.asRavi)).filter((t) => t.amountMinor === 500_000)).toHaveLength(1)
  // Asha dismisses the question: it is spending again, for both.
  const [item] = (await reviewOf(s)).items
  expect((await s.app.request(`/api/review/${item!.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect((await spending(s, november, s.asRavi)).totalMinor).toBe(500_000)
  expect((await spending(s, november)).totalMinor).toBe(500_000)
})

test('a debit is kept out of spending for a question about a Private other side only for those who see that side: to anyone else it is spending, so nothing Private shows (final review, privacy 6)', async () => {
  const s = await startWithAlerts()
  await confirmed(s, upi!, 'Made-up savings')
  await another(s, 'Made-up wallet', 'wallet', '7701')
  await s.db.withTables<Pick<FinanceTables, 'account'>>().updateTable('account').set({ private: 1 }).where('name', '=', 'Made-up wallet').execute()
  await s.arrives(paid({ amount: '5,000.00', date: '10-11-26', reference: '100000000309', to: 'MADE-UP SHOP' }))
  await captured(s, { identifier: { type: 'account', value: '7701' }, direction: 'credit', amountMinor: 500_000, date: '2026-11-11', description: 'MADE-UP SENDER', reference: '100000000310' })
  const november = 'month=2026-11'
  expect((await spending(s, november)).groups).toEqual([])
  expect((await spending(s, november, s.asRavi)).totalMinor).toBe(500_000)
})
