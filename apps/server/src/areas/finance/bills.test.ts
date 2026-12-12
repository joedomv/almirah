import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'
import { iciciCardDebit } from './parsers/icici-card-debit.ts'
import { iciciCardPayment } from './parsers/icici-card-payment.ts'
import { iciciSiPaid } from './parsers/icici-si-paid.ts'
import { iciciSiUpcoming } from './parsers/icici-si-upcoming.ts'
import { nextScheduled } from './bills.ts'
import { absorb } from './merging.ts'
import { capturing } from './proposed.ts'

// Bills and their Cycles: CAT-16 to CAT-29, acceptance 7 to 10 and 12 of the Categories spec.

type World = Awaited<ReturnType<typeof startWithAlerts>>

interface Cycle {
  id: string
  dueOn: string
  expectedMinor: number
  status: string
  transactionId: string | null
}
interface Bill {
  id: string
  kind: string
  name: string
  accountId: string
  payeeId: string | null
  instruction: string | null
  every: string
  expectedMinor: number
  fixed: boolean
  status: string
  dueOn: string | null
  cycles: Cycle[]
}

const DAY = 24 * 60 * 60_000

/** An Account Asha adds by hand: the Almirah's unless she makes it hers and Private. */
async function account(s: World, fields: Record<string, unknown> = {}) {
  const res = await s.app.request('/api/finance/accounts', s.signedIn(json('POST', { name: 'Made-up savings', kind: 'savings', ownerId: null, currency: 'INR', ...fields })))
  const { id }: { id: string } = await res.json()
  return id
}

const bills = async (s: World, as = s.signedIn) => (await s.get<{ bills: Bill[] }>('/api/finance/bills', as)).bills

/** A Bill Asha adds by hand (CAT-21). */
async function added(s: World, accountId: string, fields: Record<string, unknown> = {}) {
  const res = await s.app.request('/api/finance/bills', s.signedIn(json('POST', { accountId, name: 'Made-up broadband', every: 'month', expectedMinor: 99_900, fixed: false, dueOn: '2026-12-20', ...fields })))
  expect(res.status).toBe(201)
  const { id }: { id: string } = await res.json()
  return id
}

test('a Member adds a Bill by hand: it is confirmed, with its first Cycle, and seen by whoever sees its Account (CAT-16, CAT-21, CAT-22)', async () => {
  const s = await startWithAlerts()
  const id = await added(s, await account(s))
  const [bill] = await bills(s)
  expect(bill).toMatchObject({ id, kind: 'payee', name: 'Made-up broadband', every: 'month', expectedMinor: 99_900, fixed: false, status: 'confirmed' })
  expect(bill!.cycles).toEqual([{ id: expect.any(String), dueOn: '2026-12-20', expectedMinor: 99_900, status: 'upcoming', transactionId: null }])
  expect((await bills(s, s.asRavi)).map((b) => b.id)).toEqual([id])
})

test('a Bill on a Private Account is seen by nobody else (ADR 0003)', async () => {
  const s = await startWithAlerts()
  await added(s, await account(s, { ownerId: s.ashaPerson, private: true }))
  expect(await bills(s)).toHaveLength(1)
  expect(await bills(s, s.asRavi)).toEqual([])
})

test.each([
  ['2026-12-16T10:00:00Z', 'upcoming'],
  ['2026-12-17T10:00:00Z', 'due'],
  ['2026-12-20T10:00:00Z', 'due'],
  // In the Almirah's time zone (Asia/Kolkata) it is already the 21st.
  ['2026-12-20T19:00:00Z', 'overdue'],
])('at %s an unpaid Cycle due on the 20th is %s: due three days before, overdue the day after (CAT-25, acceptance 10)', async (at, status) => {
  const s = await startWithAlerts()
  await added(s, await account(s))
  s.clock.now = Date.parse(at)
  expect((await bills(s))[0]!.cycles[0]!.status).toBe(status)
})


/** The Almirah's HDFC account ending 9914, confirmed from Asha's first alert; and the Payee that alert paid. */
async function shared(s: World) {
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  const accountId = proposed[0]!.id
  await s.app.request(`/api/finance/accounts/${accountId}/confirm`, s.signedIn(json('POST', { name: 'Made-up joint savings', ownerId: null, private: false })))
  const { transactions } = await s.get<{ transactions: { payee: { id: string } | null }[] }>(`/api/finance/transactions?accountId=${accountId}`)
  return { accountId, payeeId: transactions[0]!.payee!.id }
}

let references = 100000000200
/** A Capture that arrived in Asha's inbox with these fields, routed as the fetch job routes one (CAP-16). */
async function captured(s: World, fields: Record<string, unknown>, kind = 'finance.alert.made-up') {
  const asha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  const id = `made-up-capture-${Math.random()}`
  const all = { ...hdfcUpiDebit.fixtures[0]!.fields, reference: String(references++), ...fields }
  await asha.insert('capture', { id, kind, person_id: s.ashaPerson, private: 1, source: 'gmail', raw_text: 'Made-up alert', fields: JSON.stringify(all) })
  return asha.transaction((write) => capturing.route({ id, kind, personId: s.ashaPerson, fields: all }, write))
}

test.each([
  ['four days after the due date, 10% above', false, '2026-12-24', 110_000, 'paid'],
  ['four days before, 20% below', false, '2026-12-16', 80_000, 'paid'],
  ['six days after', false, '2026-12-26', 100_000, 'overdue'],
  ['21% above', false, '2026-12-20', 121_000, 'overdue'],
  ['four days after, 10% above, on a fixed Bill', true, '2026-12-24', 110_000, 'overdue'],
  ['on the day, the exact amount, on a fixed Bill', true, '2026-12-20', 100_000, 'paid'],
])('a payment to the Bill\'s Payee %s (fixed: %s, on %s, %i paise): the Cycle is %s (CAT-24, acceptance 9)', async (_what, fixed, date, amountMinor, status) => {
  const s = await startWithAlerts()
  const { accountId, payeeId } = await shared(s)
  await added(s, accountId, { payeeId, expectedMinor: 100_000, fixed })
  await captured(s, { amountMinor, date })
  s.clock.now = Date.parse('2026-12-28T10:00:00Z')
  const [cycle] = (await bills(s))[0]!.cycles
  expect(cycle!.status).toBe(status)
  expect(cycle!.transactionId === null).toBe(status !== 'paid')
})

const patchCycle = (s: World, id: string, body: unknown, as = s.signedIn) => s.app.request(`/api/finance/cycles/${id}`, as(json('PATCH', body)))

test('a Member skips a Cycle, and a payment that fits it later leaves it skipped (CAT-26)', async () => {
  const s = await startWithAlerts()
  const { accountId, payeeId } = await shared(s)
  await added(s, accountId, { payeeId, expectedMinor: 100_000 })
  const cycle = (await bills(s))[0]!.cycles[0]!
  expect((await patchCycle(s, cycle.id, { status: 'skipped' })).status).toBe(200)
  await captured(s, { amountMinor: 100_000, date: '2026-12-20' })
  expect((await bills(s))[0]!.cycles[0]).toMatchObject({ status: 'skipped', transactionId: null })
})

test('a Member links a Cycle to a Transaction, or marks it paid with none; code never changes either (CAT-26)', async () => {
  const s = await startWithAlerts()
  const { accountId, payeeId } = await shared(s)
  await added(s, accountId, { payeeId, expectedMinor: 100_000 })
  await added(s, accountId, { payeeId, expectedMinor: 500_000, name: 'Made-up rent' })
  const [broadband, rent] = await bills(s)
  // A payment that fits the broadband Bill; the Member says it paid the rent.
  await captured(s, { amountMinor: 100_000, date: '2026-12-20' })
  const paid = (await bills(s))[0]!.cycles[0]!.transactionId!
  expect((await patchCycle(s, rent!.cycles[0]!.id, { status: 'paid', transactionId: paid })).status).toBe(200)
  expect((await patchCycle(s, broadband!.cycles[0]!.id, { status: 'paid', transactionId: null })).status).toBe(200)
  const after = await bills(s)
  expect(after[0]!.cycles[0]).toMatchObject({ status: 'paid', transactionId: null })
  expect(after[1]!.cycles[0]).toMatchObject({ status: 'paid', transactionId: paid })
  // Its Captures may change it again (TXN-15): the Member's link stays.
  await captured(s, { amountMinor: 100_000, date: '2026-12-20', reference: '100000000299' })
  expect((await bills(s))[1]!.cycles[0]).toMatchObject({ status: 'paid', transactionId: paid })
})

test('a Cycle of a Bill the Member cannot see is answered as missing, and a Transaction they cannot see cannot be linked (CAT-26)', async () => {
  const s = await startWithAlerts()
  const own = await account(s, { ownerId: s.ashaPerson, private: true })
  await added(s, own)
  const [bill] = await bills(s)
  expect((await patchCycle(s, bill!.cycles[0]!.id, { status: 'skipped' }, s.asRavi)).status).toBe(404)
  expect((await patchCycle(s, bill!.cycles[0]!.id, { status: 'paid', transactionId: 'made-up-transaction' })).status).toBe(400)
  expect((await patchCycle(s, bill!.cycles[0]!.id, { status: 'late' })).status).toBe(400)
})

test('a Member edits, pauses and deletes a Bill (CAT-21)', async () => {
  const s = await startWithAlerts()
  const { accountId, payeeId } = await shared(s)
  const id = await added(s, accountId, { payeeId, expectedMinor: 100_000 })
  const patch = (body: unknown) => s.app.request(`/api/finance/bills/${id}`, s.signedIn(json('PATCH', body)))
  expect((await patch({ name: 'Made-up fibre', expectedMinor: 120_000, every: 'quarter' })).status).toBe(200)
  expect((await bills(s))[0]).toMatchObject({ name: 'Made-up fibre', expectedMinor: 120_000, every: 'quarter', status: 'confirmed' })
  expect((await patch({ paused: true })).status).toBe(200)
  // A paused Bill's Cycles are paid by nothing.
  await captured(s, { amountMinor: 100_000, date: '2026-12-20' })
  expect((await bills(s))[0]).toMatchObject({ status: 'paused', cycles: [{ transactionId: null }] })
  expect((await s.app.request(`/api/finance/bills/${id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect(await bills(s)).toEqual([])
  expect((await s.app.request(`/api/finance/bills/${id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(404)
})

/** The Almirah's ICICI credit card ending 5521, confirmed from Asha's first card alert. */
async function card(s: World) {
  await s.arrives(iciciCardDebit.fixtures[0])
  const { proposed }: { proposed: { id: string }[] } = await s.get('/api/finance/accounts/proposed')
  await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(json('POST', { name: 'Made-up card', ownerId: null, private: false })))
  return proposed[0]!.id
}

const suggestions = async (s: World, as = s.signedIn) => (await bills(s, as)).filter((bill) => bill.status === 'suggested')

test('a standing-instruction email suggests a Bill carrying its Payee, amount, due date and instruction id (CAT-17, acceptance 7)', async () => {
  const s = await startWithAlerts()
  const accountId = await card(s)
  await s.arrives(iciciSiUpcoming.fixtures[0])
  expect(await suggestions(s)).toEqual([
    expect.objectContaining({ kind: 'payee', accountId, name: 'Shopmart', payeeId: expect.any(String), expectedMinor: 27_455, dueOn: '2026-11-29', instruction: 'Qw3rTy7UiO', every: 'month', cycles: [] }),
  ])
  // Seen as its Account is: Ravi sees the Almirah's card, so he sees it too (ADR 0003).
  expect(await suggestions(s, s.asRavi)).toHaveLength(1)
})

test('a payment made under an instruction suggests its Bill, due a month on; a second one does not suggest it again (CAT-17)', async () => {
  const s = await startWithAlerts()
  await card(s)
  await s.arrives(iciciSiPaid.fixtures[0])
  await s.arrives({ ...iciciSiPaid.fixtures[0]!, text: iciciSiPaid.fixtures[0]!.text!.replace('29/11/2026', '29/12/2026') })
  expect(await suggestions(s)).toEqual([expect.objectContaining({ name: 'Shopmart', expectedMinor: 27_455, dueOn: '2026-12-29', instruction: 'Qw3rTy7UiO' })])
})

test('an upcoming notice that arrives before its Account waits, and suggests its Bill once the Account is there (CAP-19, CAT-17)', async () => {
  const s = await startWithAlerts()
  await s.arrives(iciciSiUpcoming.fixtures[0])
  expect(await suggestions(s)).toEqual([])
  await card(s)
  s.clock.now += DAY
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  expect((await suggestions(s)).filter((b) => b.kind === 'payee')).toEqual([expect.objectContaining({ instruction: 'Qw3rTy7UiO' })])
})

test('confirming a suggestion makes it a Bill with its first Cycle; a dismissed one is never suggested again (CAT-19)', async () => {
  const s = await startWithAlerts()
  await card(s)
  await s.arrives(iciciSiUpcoming.fixtures[0])
  const [suggested] = await suggestions(s)
  expect((await s.app.request(`/api/finance/bills/suggestions/${suggested!.id}/confirm`, s.signedIn(json('POST', { dueOn: '2026-12-29' })))).status).toBe(200)
  expect((await bills(s))[0]).toMatchObject({ status: 'confirmed', cycles: [{ dueOn: '2026-12-29', expectedMinor: 27_455, status: 'upcoming' }] })
  // Confirmed once: not a suggestion any more.
  expect((await s.app.request(`/api/finance/bills/suggestions/${suggested!.id}/confirm`, s.signedIn(json('POST', {})))).status).toBe(404)

  const other = await startWithAlerts()
  await card(other)
  await other.arrives(iciciSiUpcoming.fixtures[0])
  const [dismissed] = await suggestions(other)
  expect((await other.app.request(`/api/finance/bills/suggestions/${dismissed!.id}/dismiss`, other.signedIn(json('POST', {})))).status).toBe(204)
  await other.arrives({ ...iciciSiUpcoming.fixtures[0]!, text: iciciSiUpcoming.fixtures[0]!.text!.replace('29/11/2026', '29/12/2026') })
  await other.arrives(iciciSiPaid.fixtures[0])
  expect(await bills(other)).toEqual([])
})

test('an upcoming notice sets the amount and due date of its Bill\'s Cycle (CAT-23)', async () => {
  const s = await startWithAlerts()
  await card(s)
  await s.arrives(iciciSiUpcoming.fixtures[0])
  const [suggested] = await suggestions(s)
  await s.app.request(`/api/finance/bills/suggestions/${suggested!.id}/confirm`, s.signedIn(json('POST', { dueOn: '2026-12-27' })))
  await s.arrives({ ...iciciSiUpcoming.fixtures[0]!, text: iciciSiUpcoming.fixtures[0]!.text!.replace('29/11/2026', '29/12/2026').replace('274.55', '301.00') })
  expect((await bills(s))[0]!.cycles).toEqual([expect.objectContaining({ dueOn: '2026-12-29', expectedMinor: 30_100 })])
})

/** A day passes, so the daily Bills job runs as each Member. */
async function daily(s: World) {
  s.clock.now += DAY
  for (let i = 0; i < 5; i++) await s.jobs.tick()
}

const gym = (date: string, amountMinor: number) => ({ description: 'MADE-UP FITNESS STUDIO', date, amountMinor })

test.each([
  ['three monthly payments, amounts within 20%', 1, [gym('2026-09-05', 150_000), gym('2026-10-08', 165_000), gym('2026-11-04', 150_000)]],
  ['two monthly payments', 0, [gym('2026-10-05', 150_000), gym('2026-11-05', 150_000)]],
  ['three payments, one five days off the month', 0, [gym('2026-09-05', 150_000), gym('2026-10-10', 150_000), gym('2026-11-05', 150_000)]],
  ['three monthly payments, one 25% above', 0, [gym('2026-09-05', 150_000), gym('2026-10-05', 187_500), gym('2026-11-05', 150_000)]],
])('%s to one Payee: %i Bill suggestions (CAT-18, acceptance 8)', async (_what, count, payments) => {
  const s = await startWithAlerts()
  const { accountId } = await shared(s)
  for (const payment of payments) await captured(s, payment)
  await daily(s)
  const found = await suggestions(s)
  expect(found).toHaveLength(count)
  if (count) expect(found[0]).toMatchObject({ accountId, name: expect.stringMatching(/fitness/i), payeeId: expect.any(String), expectedMinor: 150_000, dueOn: '2026-12-04', instruction: null, fixed: false })
  // Made once: the next day does not suggest it again.
  await daily(s)
  expect(await suggestions(s)).toHaveLength(count)
})

test('each day, a confirmed Bill whose last Cycle is past gets its next one; a paused Bill gets none (CAT-22, CAT-25)', async () => {
  const s = await startWithAlerts()
  const accountId = await account(s)
  await added(s, accountId, { dueOn: '2026-12-20' })
  const paused = await added(s, accountId, { dueOn: '2026-12-20', name: 'Made-up paused' })
  await s.app.request(`/api/finance/bills/${paused}`, s.signedIn(json('PATCH', { paused: true })))
  s.clock.now = Date.parse('2026-12-20T10:00:00Z')
  await daily(s)
  const [bill, still] = await bills(s)
  expect(bill!.cycles.map((c) => [c.dueOn, c.status])).toEqual([['2026-12-20', 'overdue'], ['2027-01-20', 'upcoming']])
  expect(still!.cycles).toHaveLength(1)
})

/** An Account of the Almirah's with an HDFC identifier, so alerts for it are routed to it (TXN-6). */
async function identified(s: World, kind: string, value: string, fields: Record<string, unknown> = {}) {
  const id = await account(s, { kind, name: `Made-up ${kind}`, institution: 'HDFC Bank', ...fields })
  const finance: Kysely<any> = s.db // Finance's tables are not in the core's type
  await finance.insertInto('account_identifier').values({ id: `made-up-identifier-${value}`, account_id: id, type: 'account', value, holder_id: null }).execute()
  return id
}

const confirm = (s: World, id: string, body: unknown) => s.app.request(`/api/finance/bills/suggestions/${id}/confirm`, s.signedIn(json('POST', body)))

test('a credit card, a loan and an Overdraft loan each get a suggested Bill of their own, once (CAT-20, CAT-29)', async () => {
  const s = await startWithAlerts()
  const cardId = await card(s)
  const loanId = await identified(s, 'loan', '7701')
  const overdraftId = await identified(s, 'overdraft_loan', '7702')
  await daily(s)
  await daily(s)
  const found = await suggestions(s)
  expect(found.map((b) => [b.accountId, b.kind, b.fixed])).toEqual(expect.arrayContaining([[cardId, 'card', false], [loanId, 'loan', true], [overdraftId, 'interest', false]]))
  expect(found).toHaveLength(3)
  // It has no due date of its own: the Member gives one.
  expect((await confirm(s, found[0]!.id, {})).status).toBe(400)
})

test('an EMI is paid by a Transfer into its loan: a fixed Bill on the loan Account (CAT-29, ADR 0003)', async () => {
  const s = await startWithAlerts()
  const { accountId: savings } = await shared(s)
  // Asha's own loan: an EMI from the joint savings goes into it by itself (TXN-19).
  await identified(s, 'loan', '7701', { ownerId: s.ashaPerson })
  await daily(s)
  const emi = (await suggestions(s)).find((b) => b.kind === 'loan')!
  expect((await confirm(s, emi.id, { dueOn: '2026-12-10', expectedMinor: 2_345_600 })).status).toBe(200)
  await captured(s, { amountMinor: 2_345_600, date: '2026-12-10', description: 'MADE-UP HOME LOAN EMI' })
  const { transactions } = await s.get<{ transactions: { id: string; amountMinor: number; transfer: unknown }[] }>(`/api/finance/transactions?accountId=${savings}`)
  const debit = transactions.find((t) => t.amountMinor === 2_345_600)!
  expect(debit.transfer).not.toBeNull()
  expect((await bills(s)).find((b) => b.id === emi.id)!.cycles[0]).toMatchObject({ status: 'paid', transactionId: debit.id })
})

test('an Overdraft loan\'s interest Bill expects more after a withdrawal, and its next interest entry pays the Cycle whatever its amount (CAT-29, acceptance 12)', async () => {
  const s = await startWithAlerts()
  // ₹10,00,000 owed.
  const overdraft = await identified(s, 'overdraft_loan', '7702', { balanceMinor: 100_000_000 })
  await daily(s)
  const interest = (await suggestions(s)).find((b) => b.kind === 'interest')!
  // 9% a year: ₹10,00,000 × 9% ÷ 12 = ₹7,500.
  expect((await confirm(s, interest.id, { dueOn: '2026-12-31', rateBp: 900 })).status).toBe(200)
  const expected = async () => (await bills(s)).find((b) => b.id === interest.id)!.cycles[0]!
  expect((await expected()).expectedMinor).toBe(750_000)
  // ₹2,00,000 withdrawn: ₹12,00,000 owed, so ₹9,000.
  await captured(s, { identifier: { type: 'account', value: '7702' }, amountMinor: 20_000_000, date: '2026-12-12', description: 'MADE-UP WITHDRAWAL' })
  expect((await expected()).expectedMinor).toBe(900_000)
  await captured(s, { identifier: { type: 'account', value: '7702' }, amountMinor: 912_345, date: '2026-12-31', description: 'INTEREST CHARGED' })
  expect(await expected()).toMatchObject({ status: 'paid', transactionId: expect.any(String) })
  expect(overdraft).toBeTruthy()
})

test('a payment that could pay two Cycles waits in Review for its Member, who says which it paid, or none (CAT-24)', async () => {
  const s = await startWithAlerts()
  const { accountId, payeeId } = await shared(s)
  await added(s, accountId, { payeeId, expectedMinor: 100_000, name: 'Made-up tuition, first child' })
  await added(s, accountId, { payeeId, expectedMinor: 105_000, name: 'Made-up tuition, second child', dueOn: '2026-12-21' })
  await captured(s, { amountMinor: 102_000, date: '2026-12-20' })
  expect((await bills(s)).flatMap((b) => b.cycles.map((c) => c.status))).toEqual(['upcoming', 'upcoming'])
  const { items } = await s.get<{ items: { id: string; kind: string }[] }>('/api/review')
  const item = items.find((i) => i.kind === 'finance.bill-payment')!
  expect((await s.get<{ items: unknown[] }>('/api/review', s.asRavi)).items).toEqual([])
  const view = await s.get<{ cycles: { id: string; bill: string; dueOn: string }[] }>(`/api/finance/review/${item.id}`)
  expect(view.cycles.map((c) => c.bill)).toEqual(['Made-up tuition, first child', 'Made-up tuition, second child'])
  expect((await s.app.request(`/api/finance/review/${item.id}`, s.signedIn(json('POST', { cycleId: view.cycles[1]!.id })))).status).toBe(200)
  const after = await bills(s)
  expect(after.map((b) => b.cycles[0]!.status)).toEqual(['upcoming', 'paid'])
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.filter((i) => i.kind === 'finance.bill-payment')).toEqual([])
})

test('Home asks for the Bills of a scope of Persons: only their Accounts\' (APP-8, APP-9)', async () => {
  const s = await startWithAlerts()
  await added(s, await account(s, { ownerId: s.ashaPerson }), { name: 'Made-up Asha phone' })
  await added(s, await account(s), { name: 'Made-up family rent' })
  const scoped = async (persons: string) => (await s.get<{ bills: Bill[] }>(`/api/finance/bills?persons=${persons}`)).bills.map((b) => b.name)
  expect(await scoped(s.ashaPerson)).toEqual(['Made-up Asha phone'])
  expect(await scoped(s.raviPerson)).toEqual([])
  expect((await bills(s)).map((b) => b.name)).toEqual(['Made-up Asha phone', 'Made-up family rent'])
})

/** The Almirah's card, with its own Bill confirmed, due on the 20th (CAT-20). */
async function cardBill(s: World) {
  const cardId = await card(s)
  await daily(s)
  const bill = (await suggestions(s)).find((b) => b.kind === 'card')!
  await confirm(s, bill.id, { dueOn: '2026-12-20' })
  return { cardId, billId: bill.id }
}

/** A card bill paid from an Asha's HDFC account ending 9917: her savings' debit, and the card's own "payment received" alert. */
async function paysCard(s: World, amountMinor = 2_875_040) {
  await captured(s, { identifier: { type: 'account', value: '9917' }, amountMinor, date: '2026-12-19', description: 'MADE-UP CARD PAYMENT' })
  await captured(s, { institution: 'ICICI Bank', identifier: { type: 'card', value: '5521' }, direction: 'credit', amountMinor, date: '2026-12-19', description: null }, iciciCardPayment.kind)
}

const cycleOf = async (s: World, billId: string, as = s.signedIn) => (await bills(s, as)).find((b) => b.id === billId)?.cycles[0]

test('a shared card Bill is not marked paid by a Transfer whose other leg is a Private Account, by its credit leg either, for anyone (ADR 0014, review finding 1)', async () => {
  const s = await startWithAlerts()
  const { billId } = await cardBill(s)
  await identified(s, 'savings', '9917', { ownerId: s.ashaPerson, private: true })
  await paysCard(s)
  expect(await cycleOf(s, billId)).toMatchObject({ status: 'upcoming', transactionId: null })
  expect(await cycleOf(s, billId, s.asRavi)).toMatchObject({ status: 'upcoming', transactionId: null })
})

test('a Full Member cannot link a payment from an Account a Limited Member cannot see to that Member\'s Bill (ADR 0014, review finding 1)', async () => {
  const s = await startWithAlerts()
  const { accountId } = await shared(s)
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  const { member } = await s.get<{ member: { personId: string } }>('/api/me', asKavi)
  const kavis = await account(s, { name: 'Made-up pocket money', kind: 'cash', ownerId: member.personId })
  await added(s, kavis, { name: 'Made-up phone' })
  const [bill] = (await bills(s)).filter((b) => b.name === 'Made-up phone')
  const { transactions } = await s.get<{ transactions: { id: string }[] }>(`/api/finance/transactions?accountId=${accountId}`)
  expect((await patchCycle(s, bill!.cycles[0]!.id, { status: 'paid', transactionId: transactions[0]!.id })).status).toBe(400)
})

test('an Account made Private after it paid a shared Bill: the Cycle opens again; one a Member marked paid with no payment stays (ADR 0014, review finding 2)', async () => {
  const s = await startWithAlerts()
  const { billId } = await cardBill(s)
  const savings = await identified(s, 'savings', '9917', { ownerId: s.ashaPerson })
  const by = await added(s, savings, { name: 'Made-up said paid', dueOn: '2026-12-21' })
  await patchCycle(s, (await cycleOf(s, by))!.id, { status: 'paid' })
  await paysCard(s)
  expect(await cycleOf(s, billId)).toMatchObject({ status: 'paid' })
  expect((await s.app.request(`/api/finance/accounts/${savings}`, s.signedIn(json('PATCH', { private: true })))).status).toBe(200)
  expect(await cycleOf(s, billId, s.asRavi)).toMatchObject({ status: 'upcoming', transactionId: null })
  expect(await cycleOf(s, billId)).toMatchObject({ status: 'upcoming', transactionId: null })
  expect(await cycleOf(s, by)).toMatchObject({ status: 'paid' })
})

test('an EMI a Member says went into the loan pays its Cycle at once (review finding 5)', async () => {
  const s = await startWithAlerts()
  await shared(s)
  // Two loans of Asha's, so the rule cannot tell which an EMI went into: Review asks her (TXN-19).
  const loanId = await identified(s, 'loan', '7701', { ownerId: s.ashaPerson, name: 'Made-up home loan' })
  await identified(s, 'loan', '7703', { ownerId: s.ashaPerson, name: 'Made-up car loan' })
  await daily(s)
  const emi = (await suggestions(s)).find((b) => b.kind === 'loan' && b.accountId === loanId)!
  await confirm(s, emi.id, { dueOn: '2026-12-10', expectedMinor: 2_345_600 })
  await captured(s, { amountMinor: 2_345_600, date: '2026-12-10', description: 'MADE-UP LOAN EMI' })
  const { items } = await s.get<{ items: { id: string; kind: string }[] }>('/api/review')
  const item = items.find((i) => i.kind === 'finance.transfer')!
  expect((await s.app.request(`/api/finance/review/${item.id}`, s.signedIn(json('POST', { accountId: loanId })))).status).toBe(200)
  expect(await cycleOf(s, emi.id)).toMatchObject({ status: 'paid', transactionId: expect.any(String) })
})

test('an Overdraft withdrawal is never taken for interest: it waits as a Transfer and pays no interest Cycle, before or after it is paired (#52 review finding 5, #49 review finding 7)', async () => {
  const s = await startWithAlerts()
  await shared(s)
  await identified(s, 'overdraft_loan', '7702', { balanceMinor: 100_000_000 })
  await daily(s)
  const interest = (await suggestions(s)).find((b) => b.kind === 'interest')!
  await confirm(s, interest.id, { dueOn: '2026-12-12' })
  await captured(s, { identifier: { type: 'account', value: '7702' }, amountMinor: 5_000_000, date: '2026-12-12', description: 'MADE-UP TRANSFER TO 9914' })
  expect(await cycleOf(s, interest.id)).toMatchObject({ status: 'upcoming', transactionId: null })
  await captured(s, { direction: 'credit', amountMinor: 5_000_000, date: '2026-12-12', description: 'MADE-UP FROM OVERDRAFT' })
  expect(await cycleOf(s, interest.id)).toMatchObject({ status: 'upcoming', transactionId: null })
})

test.each([['code', false], ['a Member', true]])('a Transaction absorbed into another hands on the Cycle it paid, marked by %s (review finding 6)', async (_who, byMember) => {
  const s = await startWithAlerts()
  const { accountId, payeeId } = await shared(s)
  const billId = await added(s, accountId, { payeeId, expectedMinor: 100_000 })
  await captured(s, { amountMinor: 100_000, date: '2026-12-20' })
  await captured(s, { amountMinor: 100_000, date: '2026-12-21' })
  const cycle = (await cycleOf(s, billId))!
  if (byMember) await patchCycle(s, cycle.id, { status: 'paid', transactionId: cycle.transactionId })
  const asha = s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  const columns = ['id', 'reference', 'spender_id', 'notes', 'refund_of', 'payee_id', 'category_id', 'member_set'] as const
  const [from, into] = await asha.selectFrom('transaction').select(columns).where('amount_minor', '=', 100_000).orderBy('on_date').execute()
  await asha.transaction((write) => absorb(write, from, into))
  expect(await cycleOf(s, billId)).toMatchObject({ status: 'paid', transactionId: into.id })
})

test('a merchant\'s refund on the card is no payment of the card\'s Bill (review finding 7)', async () => {
  const s = await startWithAlerts()
  const { billId } = await cardBill(s)
  // The card's purchase, then the shop's refund of it, near the card Bill's due date.
  await captured(s, { institution: 'ICICI Bank', identifier: { type: 'card', value: '5521' }, direction: 'credit', amountMinor: 556_800, date: '2026-12-19', description: 'SHOPMART PAY IN E COMMERCE', upi: undefined, vpa: undefined })
  expect(await cycleOf(s, billId)).toMatchObject({ status: 'upcoming', transactionId: null })
})

test('a payment that paid a Cycle and is then refunded in full no longer pays it (review finding 7)', async () => {
  const s = await startWithAlerts()
  const { accountId, payeeId } = await shared(s)
  const billId = await added(s, accountId, { payeeId, expectedMinor: 100_000 })
  await captured(s, { amountMinor: 100_000, date: '2026-12-20' })
  expect(await cycleOf(s, billId)).toMatchObject({ status: 'paid', transactionId: expect.any(String) })
  await captured(s, { direction: 'credit', amountMinor: 100_000, date: '2026-12-21' })
  expect(await cycleOf(s, billId)).toMatchObject({ transactionId: null })
})

test('a Transaction is linked only with paid, and to one Cycle a Member chose; a Member\'s "none" in Review holds when it is matched again (review finding 8)', async () => {
  const s = await startWithAlerts()
  const { accountId, payeeId } = await shared(s)
  await added(s, accountId, { payeeId, expectedMinor: 100_000, name: 'Made-up tuition, first child' })
  await added(s, accountId, { payeeId, expectedMinor: 105_000, name: 'Made-up tuition, second child', dueOn: '2026-12-21' })
  await captured(s, { amountMinor: 102_000, date: '2026-12-20' })
  const [first, second] = await bills(s)
  const { transactions } = await s.get<{ transactions: { id: string; amountMinor: number }[] }>(`/api/finance/transactions?accountId=${accountId}`)
  const paid = transactions.find((t) => t.amountMinor === 102_000)!.id
  expect((await patchCycle(s, first!.cycles[0]!.id, { status: 'skipped', transactionId: paid })).status).toBe(400)
  // "None" in Review: the Member says it paid neither.
  const { items } = await s.get<{ items: { id: string; kind: string }[] }>('/api/review')
  await s.app.request(`/api/finance/review/${items.find((i) => i.kind === 'finance.bill-payment')!.id}`, s.signedIn(json('POST', { cycleId: null })))
  await s.app.request(`/api/finance/transactions/${paid}`, s.signedIn(json('PATCH', { payeeId })))
  expect((await bills(s)).map((b) => b.cycles[0]!.transactionId)).toEqual([null, null])
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.filter((i) => i.kind === 'finance.bill-payment')).toEqual([])
  // Then she links it after all: to one Cycle, not two.
  expect((await patchCycle(s, first!.cycles[0]!.id, { status: 'paid', transactionId: paid })).status).toBe(200)
  expect((await patchCycle(s, second!.cycles[0]!.id, { status: 'paid', transactionId: paid })).status).toBe(400)
})

test('Cycles keep to their Bill\'s schedule: the 31st is the 28th in February and the 31st again in March; a 29 February comes back in a leap year (review finding 9)', () => {
  const monthly = { every: 'month' as const, every_days: null }
  expect([nextScheduled('2027-01-31', monthly, '2027-01-31'), nextScheduled('2027-01-31', monthly, '2027-02-28')]).toEqual(['2027-02-28', '2027-03-31'])
  const yearly = { every: 'year' as const, every_days: null }
  expect([nextScheduled('2028-02-29', yearly, '2028-02-29'), nextScheduled('2028-02-29', yearly, '2031-02-28')]).toEqual(['2029-02-28', '2032-02-29'])
  expect(nextScheduled('2026-12-01', { every: 'days', every_days: 10 }, '2026-12-15')).toBe('2026-12-21')
})

test('a notice that moves one Cycle moves that one only: the next keeps to the schedule (review finding 9)', async () => {
  const s = await startWithAlerts()
  await card(s)
  await s.arrives(iciciSiUpcoming.fixtures[0])
  const [suggested] = await suggestions(s)
  await confirm(s, suggested!.id, { dueOn: '2026-12-27' })
  await s.arrives({ ...iciciSiUpcoming.fixtures[0]!, text: iciciSiUpcoming.fixtures[0]!.text!.replace('29/11/2026', '29/12/2026') })
  s.clock.now = Date.parse('2026-12-30T10:00:00Z')
  await daily(s)
  expect((await bills(s)).find((b) => b.id === suggested!.id)!.cycles.map((c) => c.dueOn)).toEqual(['2026-12-29', '2027-01-27'])
})

test('a notice for the day of a Cycle already paid moves no other Cycle onto it (review finding 10)', async () => {
  const s = await startWithAlerts()
  await card(s)
  await s.arrives(iciciSiUpcoming.fixtures[0])
  const [suggested] = await suggestions(s)
  await confirm(s, suggested!.id, { dueOn: '2026-12-07' })
  await s.app.request(`/api/finance/bills/${suggested!.id}`, s.signedIn(json('PATCH', { every: 'days', everyDays: 7 })))
  await patchCycle(s, (await cycleOf(s, suggested!.id))!.id, { status: 'paid' })
  s.clock.now = Date.parse('2026-12-08T10:00:00Z')
  await daily(s)
  await s.arrives({ ...iciciSiUpcoming.fixtures[0]!, text: iciciSiUpcoming.fixtures[0]!.text!.replace('29/11/2026', '07/12/2026') })
  expect((await bills(s)).find((b) => b.id === suggested!.id)!.cycles.map((c) => [c.dueOn, c.status])).toEqual([['2026-12-07', 'paid'], ['2026-12-14', 'upcoming']])
})

test('a notice under a new instruction id for the same Payee is a Bill of its own, not the old one\'s (review finding 10)', async () => {
  const s = await startWithAlerts()
  await card(s)
  await s.arrives(iciciSiUpcoming.fixtures[0])
  const [first] = await suggestions(s)
  await confirm(s, first!.id, { dueOn: '2026-12-27' })
  await s.arrives({ ...iciciSiUpcoming.fixtures[0]!, text: iciciSiUpcoming.fixtures[0]!.text!.replace('29/11/2026', '28/12/2026').replace('Qw3rTy7UiO', 'Zx9cVb8NmL') })
  expect((await bills(s)).find((b) => b.id === first!.id)!.cycles.map((c) => c.dueOn)).toEqual(['2026-12-27'])
  expect((await suggestions(s)).filter((b) => b.kind === 'payee')).toEqual([expect.objectContaining({ instruction: 'Zx9cVb8NmL', dueOn: '2026-12-28' })])
})

const rent = (date: string, amountMinor = 2_500_000) => ({ description: 'MADE-UP LANDLORD', date, amountMinor })

test.each([
  ['three monthly rents, and a deposit of another amount in between and after', 1, [rent('2026-09-05'), rent('2026-09-20', 5_000_000), rent('2026-10-05'), rent('2026-11-05'), rent('2026-11-20', 300_000)]],
  ['weekly purchases of about the same amount, some a month apart', 0, ['2026-09-05', '2026-09-12', '2026-09-19', '2026-09-26', '2026-10-03', '2026-10-05', '2026-10-12', '2026-10-19', '2026-11-05'].map((d) => rent(d))],
  ['three monthly payments more than thirteen months ago', 0, [rent('2025-07-05'), rent('2025-08-05'), rent('2025-09-05')]],
])('%s: %i Bill suggestions (CAT-18, review finding 11)', async (_what, count, payments) => {
  const s = await startWithAlerts()
  await shared(s)
  for (const payment of payments) await captured(s, payment)
  await daily(s)
  expect((await suggestions(s)).filter((b) => b.name.match(/landlord/i))).toHaveLength(count)
})

test('payments that are Transfers, or refunded in full, are no repeated payment (CAT-18, review finding 11)', async () => {
  const s = await startWithAlerts()
  await shared(s)
  // An SIP each month, into Asha's own investments: a Transfer (TXN-19).
  await identified(s, 'investment', '7704', { ownerId: s.ashaPerson })
  for (const date of ['2026-09-05', '2026-10-05', '2026-11-05']) await captured(s, { description: 'MADE-UP CLEARING CORP', date, amountMinor: 500_000 })
  // Three monthly payments to a shop, the middle one refunded in full.
  for (const date of ['2026-09-07', '2026-10-07', '2026-11-07']) await captured(s, { description: 'MADE-UP GADGETS STORE', date, amountMinor: 300_000 })
  await captured(s, { description: 'MADE-UP GADGETS STORE', direction: 'credit', date: '2026-10-08', amountMinor: 300_000 })
  await daily(s)
  expect((await suggestions(s)).filter((b) => b.kind === 'payee')).toEqual([])
})

test('a Bill\'s Payee moves to its Account\'s new side when the Account stops being Private, as its Transactions\' do (review finding 4)', async () => {
  const s = await startWithAlerts()
  const own = await identified(s, 'savings', '9917', { ownerId: s.ashaPerson, private: true })
  await captured(s, { identifier: { type: 'account', value: '9917' }, amountMinor: 100_000, date: '2026-12-05', description: 'MADE-UP FIBRE CO' })
  const payeeOf = async () => (await s.get<{ transactions: { payee: { id: string } | null }[] }>(`/api/finance/transactions?accountId=${own}`)).transactions[0]!.payee!.id
  const privatePayee = await payeeOf()
  const billId = await added(s, own, { payeeId: privatePayee, name: 'Made-up fibre' })
  await s.app.request(`/api/finance/accounts/${own}`, s.signedIn(json('PATCH', { private: false })))
  const shared = await payeeOf()
  expect(shared).not.toBe(privatePayee)
  expect((await bills(s)).find((b) => b.id === billId)!.payeeId).toBe(shared)
  // And it still matches the next payment.
  await captured(s, { identifier: { type: 'account', value: '9917' }, amountMinor: 99_900, date: '2026-12-20', description: 'MADE-UP FIBRE CO' })
  expect(await cycleOf(s, billId)).toMatchObject({ transactionId: expect.any(String) })
})

test('merging a Bill\'s Payee into another moves the Bill, a dismissed suggestion too, so it is not made again (review finding 4)', async () => {
  const s = await startWithAlerts()
  const { accountId } = await shared(s)
  for (const date of ['2026-09-05', '2026-10-05', '2026-11-05']) await captured(s, { description: 'MADE-UP GYM ONE', date, amountMinor: 150_000 })
  await daily(s)
  const [suggestion] = (await suggestions(s)).filter((b) => b.kind === 'payee')
  await s.app.request(`/api/finance/bills/suggestions/${suggestion!.id}/dismiss`, s.signedIn(json('POST', {})))
  await captured(s, { description: 'MADE-UP GYM TWO', date: '2026-11-20', amountMinor: 9_900 })
  const { transactions } = await s.get<{ transactions: { description: string; payee: { id: string } }[] }>(`/api/finance/transactions?accountId=${accountId}`)
  const into = transactions.find((t) => t.description === 'MADE-UP GYM TWO')!.payee.id
  expect((await s.app.request(`/api/finance/payees/${suggestion!.payeeId}/merge`, s.signedIn(json('POST', { into })))).status).toBe(200)
  await daily(s)
  expect((await suggestions(s)).filter((b) => b.kind === 'payee')).toEqual([])
})

test('a Bill names its Payee only to a Viewer who sees that Payee (review finding 4)', async () => {
  const s = await startWithAlerts()
  await card(s)
  await s.arrives(iciciSiUpcoming.fixtures[0])
  // The notice's Payee is held for Asha until a Transaction of hers names it.
  expect((await suggestions(s)).find((b) => b.kind === 'payee')!.payeeId).toEqual(expect.any(String))
  expect((await suggestions(s, s.asRavi)).find((b) => b.kind === 'payee')!.payeeId).toBeNull()
})

test('the Bills answer lists when the phone should remind: 9 in the morning, the Almirah\'s time, of the day each open Cycle becomes due and overdue (CAT-27, review finding 12)', async () => {
  const s = await startWithAlerts()
  const accountId = await account(s)
  await added(s, accountId, { dueOn: '2026-12-20' })
  const paid = await added(s, accountId, { dueOn: '2026-12-21', name: 'Made-up paid' })
  await patchCycle(s, (await cycleOf(s, paid))!.id, { status: 'paid' })
  const { reminders } = await s.get<{ reminders: { at: string }[] }>('/api/finance/bills')
  // 9:00 in Asia/Kolkata is 3:30 UTC.
  expect(reminders.map((r) => r.at)).toEqual(['2026-12-17T03:30:00.000Z', '2026-12-21T03:30:00.000Z'])
})

test('an Overdraft loan with more parked in it than is owed expects no interest, not the last estimate (CAT-29, #49 review finding 10)', async () => {
  const s = await startWithAlerts()
  const overdraft = await identified(s, 'overdraft_loan', '7702', { balanceMinor: 100_000_000 })
  await daily(s)
  const interest = (await suggestions(s)).find((b) => b.kind === 'interest')!
  expect((await confirm(s, interest.id, { dueOn: '2026-12-31', rateBp: 900 })).status).toBe(200)
  const expected = async () => (await bills(s)).find((b) => b.id === interest.id)!.cycles[0]!.expectedMinor
  expect(await expected()).toBe(750_000)
  // ₹12,345.67 more parked than owed.
  expect((await s.app.request(`/api/finance/accounts/${overdraft}/snapshots`, s.signedIn(json('POST', { onDate: '2026-12-06', amountMinor: -1_234_567 })))).status).toBe(201)
  expect(await expected()).toBe(0)
})

test('a shared Cycle a visible payment paid stays paid when a Private leg pairs with that payment later: nobody sees it change (ADR 0014, #49 review finding 4)', async () => {
  const s = await startWithAlerts()
  const { billId } = await cardBill(s)
  await identified(s, 'savings', '9917', { ownerId: s.ashaPerson, private: true })
  // The card's own "payment received" comes first, and pays the Cycle for everyone.
  await captured(s, { institution: 'ICICI Bank', identifier: { type: 'card', value: '5521' }, direction: 'credit', amountMinor: 2_875_040, date: '2026-12-19', description: null }, iciciCardPayment.kind)
  const paid = await cycleOf(s, billId, s.asRavi)
  expect(paid).toMatchObject({ status: 'paid', transactionId: expect.any(String) })
  // Then Asha's Private savings debit for it pairs with that credit.
  await captured(s, { identifier: { type: 'account', value: '9917' }, amountMinor: 2_875_040, date: '2026-12-19', description: 'MADE-UP CARD PAYMENT' })
  expect(await cycleOf(s, billId, s.asRavi)).toEqual(paid)
})

test('the Bills answer says "As visible to you" to a Viewer from whom a Bill is hidden, a Limited Member included (APP-10, final review finding 10)', async () => {
  const s = await startWithAlerts()
  await added(s, await account(s), { name: 'Made-up family rent' })
  const asKiran = await s.join('Kiran Example', 'kiran@example.test', 'limited')
  expect((await s.get<{ asVisibleToYou: boolean }>('/api/finance/bills')).asVisibleToYou).toBe(false)
  expect((await s.get<{ asVisibleToYou: boolean }>('/api/finance/bills', asKiran)).asVisibleToYou).toBe(true)
})

test('payments still waiting on "Is this a Transfer?" are no repeated payment until a Member says (CAT-18, final review privacy 7)', async () => {
  const s = await startWithAlerts()
  await shared(s)
  await identified(s, 'wallet', '7701', { ownerId: s.ashaPerson })
  // Three monthly debits, each matched only by amount and date by a credit into the wallet: each asks.
  for (const [date, next] of [['2026-09-07', '2026-09-08'], ['2026-10-07', '2026-10-08'], ['2026-11-07', '2026-11-08']] as const) {
    await captured(s, { description: 'MADE-UP GADGETS STORE', date, amountMinor: 300_000 })
    await captured(s, { identifier: { type: 'account', value: '7701' }, direction: 'credit', description: 'MADE-UP SENDER', date: next, amountMinor: 300_000 })
  }
  await daily(s)
  expect((await suggestions(s)).filter((b) => b.kind === 'payee')).toEqual([])
})
