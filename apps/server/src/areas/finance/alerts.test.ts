import { expect, test } from 'vitest'
import { startWithAlerts } from '../../test-support.ts'
import { iciciSiUpcoming } from './parsers/icici-si-upcoming.ts'
import { idfcBeneficiaryPaid } from './parsers/idfc-beneficiary-paid.ts'

// Every alert format of the v1 banks, delivered as mail through the fake Gmail: CAP-15 to CAP-20, acceptance 1 and 4.

type World = Awaited<ReturnType<typeof startWithAlerts>>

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
