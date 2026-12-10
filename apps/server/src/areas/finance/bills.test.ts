import { expect, test } from 'vitest'
import { jsonInit as json, startWithAlerts } from '../../test-support.ts'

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

