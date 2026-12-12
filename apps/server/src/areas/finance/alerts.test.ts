import { expect, test } from 'vitest'
import { maskedFields, oneTimePasswords } from '../../core/sources/capturing.ts'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'
import { hdfcCardNoOtp } from './parsers/hdfc-card-no-otp.ts'
import { iciciAccountCredit } from './parsers/icici-account-credit.ts'
import { iciciRtgsPayment } from './parsers/icici-rtgs-payment.ts'
import { iciciSiUpcoming } from './parsers/icici-si-upcoming.ts'
import { idfcBeneficiaryPaid } from './parsers/idfc-beneficiary-paid.ts'
import { rules } from './parsers/index.ts'

// Every alert format of the v1 banks, delivered as mail through the fake Gmail: CAP-15 to CAP-20, acceptance 1 and 4.

type World = Awaited<ReturnType<typeof startWithAlerts>>

const ASHA = 'asha@example.test'

/** What Asha can read of a table, through scoped(viewer). */
const ashas = (s: World, table: string) => s.seen(s.ashaPerson, table)

test('an "upcoming payment" notice is a Capture of an upcoming kind that waits, with the due day; it makes no Transaction, no Account and no Review item (CAP-19)', async () => {
  const s = await startWithAlerts()
  const [upcoming] = iciciSiUpcoming.fixtures
  await s.arrives(upcoming)
  const captures = await ashas(s, 'capture')
  expect(captures).toEqual([expect.objectContaining({ kind: 'finance.upcoming.icici.si', produced_by: 'rule:icici.si-upcoming', status: 'new' })])
  expect(JSON.parse(captures[0].fields)).toEqual(upcoming!.fields)
  for (const table of ['transaction', 'account', 'review_item']) expect(await ashas(s, table), table).toEqual([])
})

test("IDFC's \"your beneficiary has received\" alert names no account: its Capture waits in Review for Asha to pick one, and makes no Transaction or Account (TXN-9)", async () => {
  const s = await startWithAlerts()
  await s.arrives(idfcBeneficiaryPaid.fixtures[0])
  expect(await ashas(s, 'capture')).toEqual([expect.objectContaining({ kind: 'finance.alert.idfc.beneficiary-paid', status: 'review' })])
  expect(await reviewOf(s)).toEqual({ items: [{ id: expect.any(String), kind: 'finance.no-account' }] })
  for (const table of ['transaction', 'account']) expect(await ashas(s, table), table).toEqual([])
})

test('every fixture of every rule, delivered as mail, makes the one Capture its rule says: its kind, its fields, and the rule that read it (acceptance 1, CAP-15 to CAP-17, CAP-20)', async () => {
  const s = await startWithAlerts()
  const expected = rules.flatMap((rule) => rule.fixtures.map((fixture) => ({ kind: rule.kind, producedBy: `rule:${rule.id}`, fields: maskedFields(fixture.fields) })))
  for (const rule of rules) for (const fixture of rule.fixtures) await s.arrives(fixture)
  const captures = (await ashas(s, 'capture')).map((c) => ({ kind: c.kind, producedBy: c.produced_by, fields: JSON.parse(c.fields) }))
  const sorted = (list: unknown[]) => list.map((c) => JSON.stringify(c)).sort()
  expect(sorted(captures)).toEqual(sorted(expected))
})

test('a card alert titled "…without OTP" makes a Capture; a one-time-password mail makes none, and is labelled Processed (acceptance 4, CAP-13, CAP-18)', async () => {
  const s = await startWithAlerts()
  await s.arrives(hdfcCardNoOtp.fixtures[0])
  const otps = []
  for (const text of oneTimePasswords) otps.push(await s.arrives({ from: 'alerts@hdfcbank.bank.in', subject: 'OTP For online Ecom Transaction', text }))
  expect(await ashas(s, 'capture')).toEqual([expect.objectContaining({ kind: 'finance.alert.hdfc.card-no-otp' })])
  for (const id of otps) expect(s.google.labelsOf(ASHA, id), id).toEqual(['INBOX', 'Almirah/Processed'])
})

test('a one-time-password mail delivered again, without its label, is labelled again and never downloaded a second time (CAP-12, CAP-13, CAP-18)', async () => {
  const s = await startWithAlerts()
  const otp = { from: 'alerts@hdfcbank.bank.in', subject: 'OTP For online Ecom Transaction', text: oneTimePasswords[0]!, messageId: '<made-up-otp@hdfcbank.example>' }
  const first = await s.arrives(otp)
  const again = await s.arrives(otp)
  expect(s.google.labelsOf(ASHA, again)).toEqual(['INBOX', 'Almirah/Processed'])
  expect(s.google.fetched()).toEqual([first])
  expect(await ashas(s, 'capture')).toEqual([])
})

test('an upcoming notice whose due day does not exist, or whose amount is zero, goes to Review as unreadable, like any alert (CAP-16, CAP-19)', async () => {
  const s = await startWithAlerts()
  const [upcoming] = iciciSiUpcoming.fixtures
  await s.arrives({ ...upcoming!, text: upcoming!.text!.replace('29/11/2026', '31/02/2026') })
  await s.arrives({ ...upcoming!, text: upcoming!.text!.replace('INR 274.55', 'INR 0.00') })
  expect((await ashas(s, 'capture')).map((c) => c.status)).toEqual(['review', 'review'])
  expect(await reviewOf(s)).toEqual({ items: [expect.objectContaining({ kind: 'finance.unreadable' }), expect.objectContaining({ kind: 'finance.unreadable' })] })
})

/** Asha's confirmed ICICI savings Account whose number ends `account`, from an RTGS alert that names it. */
async function iciciSavings(s: World, account: string, amount: string) {
  const [rtgs] = iciciRtgsPayment.fixtures
  await s.arrives({ ...rtgs!, text: rtgs!.text!.replace('XXXX1234', `XXXX${account}`).replace('Rs. 5,00,000.00', `Rs. ${amount}`) })
  const { proposed }: { proposed: { id: string; identifiers: { value: string }[] }[] } = await s.get('/api/finance/accounts/proposed')
  const id = proposed.find((p) => p.identifiers.some((i) => i.value === account))!.id
  await s.app.request(`/api/finance/accounts/${id}/confirm`, s.signedIn(json('POST', { name: `Made-up ICICI ${account}`, ownerId: s.ashaPerson, private: false })))
  return id
}

/** An ICICI credit alert naming the account by its last three digits, `XX<suffix>`, on a day of its own, of an amount as many rupees, so no two are taken for one payment. */
const credit = (suffix: string, day: string) => {
  const [alert] = iciciAccountCredit.fixtures
  return { ...alert!, text: alert!.text!.replace('XX123 has been', `XX${suffix} has been`).replace('INR 1234 on 30-Sep-26', `INR ${Number(day)} on ${day}-Nov-26`) }
}

interface Items {
  items: { id: string; kind: string }[]
}
/** The Review items these tests are about. A payment to a person also asks what it was for (CAT-13): payee-questions.test.ts tests that. */
const reviewOf = async (s: World, as: World['signedIn'] = s.signedIn): Promise<Items> => ({ items: (await s.get<Items>('/api/review', as)).items.filter((item) => item.kind !== 'finance.payee-question') })
const transactionsOf = async (s: World, accountId: string) => (await s.get<{ transactions: { id: string }[] }>(`/api/finance/transactions?accountId=${accountId}`)).transactions

test('an alert that shows only the last three digits proposes no Account: it goes to Review, offering the Accounts at its bank; once Asha picks one, the digits are remembered and the next such alert goes there by itself (TXN-3, TXN-8, TXN-9)', async () => {
  const s = await startWithAlerts()
  const account = await iciciSavings(s, '9123', '1,000.00')
  await s.arrives(credit('123', '01'))
  const { proposed }: { proposed: unknown[] } = await s.get('/api/finance/accounts/proposed')
  expect(proposed).toEqual([])
  const { items } = await reviewOf(s)
  expect(items).toEqual([{ id: expect.any(String), kind: 'finance.no-account' }])
  expect(await s.get(`/api/finance/review/${items[0]!.id}`)).toMatchObject({ accounts: [{ id: account }] })
  expect((await s.app.request(`/api/finance/review/${items[0]!.id}`, s.signedIn(json('POST', { accountId: account })))).status).toBe(200)
  await s.arrives(credit('123', '02'))
  expect(await reviewOf(s)).toEqual({ items: [] })
  expect(await transactionsOf(s, account)).toHaveLength(3)
})

test('a remembered suffix that a second Account at the bank also ends with no longer routes by itself: the alert goes to Review (TXN-3, TXN-8)', async () => {
  const s = await startWithAlerts()
  const first = await iciciSavings(s, '9123', '1,000.00')
  await s.arrives(credit('123', '01'))
  const [item] = (await reviewOf(s)).items
  await s.app.request(`/api/finance/review/${item!.id}`, s.signedIn(json('POST', { accountId: first })))
  const second = await iciciSavings(s, '8123', '2,000.00')
  await s.arrives(credit('123', '02'))
  expect((await reviewOf(s)).items.map((i) => i.kind)).toEqual(['finance.no-account'])
  expect(await transactionsOf(s, first)).toHaveLength(2)
  expect(await transactionsOf(s, second)).toHaveLength(1)
})
