import { expect, test } from 'vitest'
import { oneTimePasswords } from '../../core/sources/capturing.ts'
import { startWithAlerts } from '../../test-support.ts'
import { hdfcCardNoOtp } from './parsers/hdfc-card-no-otp.ts'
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
  expect(await s.get('/api/review')).toEqual({ items: [{ id: expect.any(String), kind: 'finance.no-account' }] })
  for (const table of ['transaction', 'account']) expect(await ashas(s, table), table).toEqual([])
})

test('every fixture of every rule, delivered as mail, makes the one Capture its rule says: its kind, its fields, and the rule that read it (acceptance 1, CAP-15 to CAP-17, CAP-20)', async () => {
  const s = await startWithAlerts()
  const expected = rules.flatMap((rule) => rule.fixtures.map((fixture) => ({ kind: rule.kind, producedBy: `rule:${rule.id}`, fields: fixture.fields })))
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
  expect(await s.get('/api/review')).toEqual({ items: [expect.objectContaining({ kind: 'finance.unreadable' }), expect.objectContaining({ kind: 'finance.unreadable' })] })
})
