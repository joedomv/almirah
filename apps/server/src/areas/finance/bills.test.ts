import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'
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
  return ((await res.json()) as { id: string }).id
}

const bills = async (s: World, as = s.signedIn) => (await s.get<{ bills: Bill[] }>('/api/finance/bills', as)).bills

/** A Bill Asha adds by hand (CAT-21). */
async function added(s: World, accountId: string, fields: Record<string, unknown> = {}) {
  const res = await s.app.request('/api/finance/bills', s.signedIn(json('POST', { accountId, name: 'Made-up broadband', every: 'month', expectedMinor: 99_900, fixed: false, dueOn: '2026-12-20', ...fields })))
  expect(res.status).toBe(201)
  return ((await res.json()) as { id: string }).id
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
