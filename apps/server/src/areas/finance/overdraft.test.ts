import { expect, test } from 'vitest'
import { madeUpPdf } from '../../core/documents/made-up-pdf.ts'
import { jsonInit, startWithAlerts } from '../../test-support.ts'
import { madeUpHdfcStatement } from './statements/hdfc-savings.ts'
import { iciciOverdraft, madeUpIciciOverdraft } from './statements/icici-overdraft.ts'

// Overdraft loans (TXN-32 to TXN-38): read from their monthly statement, owed as debt, "available to withdraw" shown, and
// interest as spending.

type As = Awaited<ReturnType<typeof startWithAlerts>>['signedIn']
type Overdraft = { limitMinor: number; limitOn: string; owedMinor: number; availableMinor: number; rateBp: number | null; interestMinor: number | null; interestSavedMinor: number | null }
type Account = { id: string; kind: string; balanceMinor: number | null; balanceOn: string | null; overdraft: Overdraft | null }

const [november, december] = iciciOverdraft.fixtures

async function start() {
  const s = await startWithAlerts()
  /** Asha (unless named) uploads a PDF, and the jobs run until nothing is due: statements are read every five minutes. */
  const uploads = async (pages: Parameters<typeof madeUpPdf>[0], as: As = s.signedIn, isPrivate = false) => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(await madeUpPdf(pages))], 'statement.pdf', { type: 'application/pdf' }))
    form.set('private', String(isPrivate))
    const res = await s.app.request('/api/documents', as({ method: 'POST', body: form }))
    expect(res.status).toBe(201)
    s.clock.now += 5 * 60_000
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  /** Asha confirms her one proposed Account, of this kind, as an open one of hers. */
  const confirm = async (kind = 'overdraft_loan', ownerId: string | null = s.ashaPerson) => {
    const { proposed } = await s.get<{ proposed: { id: string; kind: string }[] }>('/api/finance/accounts/proposed')
    expect(proposed).toMatchObject([{ kind }])
    const res = await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(jsonInit('POST', { name: `Made-up ${kind}`, ownerId, private: false })))
    expect(res.status).toBe(200)
    return proposed[0]!.id
  }
  const account = async (id: string, as: As = s.signedIn) => (await s.get<{ accounts: Account[] }>('/api/finance/accounts', as)).accounts.find((a) => a.id === id)!
  return { ...s, uploads, confirm, account }
}

test('an Overdraft loan statement keeps what is owed as the balance and its summary on the Account: the limit, the rate, the interest and the interest saved, and "available to withdraw" is the limit less what is owed (TXN-33, TXN-36, TXN-38, acceptance 14)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  const id = await s.confirm()
  expect(await s.account(id)).toMatchObject({
    kind: 'overdraft_loan',
    balanceMinor: 1_900_000_00,
    balanceOn: '2026-12-02',
    overdraft: { limitMinor: 2_500_000_00, limitOn: '2026-12-02', owedMinor: 1_900_000_00, availableMinor: 600_000_00, rateBp: 850, interestMinor: 13_273_97, interestSavedMinor: 2_873_42 },
  })
})

type Spending = { totalMinor: number; groups: { name: string; amountMinor: number }[] }

test('each interest entry on an Overdraft loan is spending under "Loan EMIs & interest", and its collection paid in is no refund of it; money paid in is no spending (TXN-34, TXN-35, acceptance 13)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  await s.confirm()
  // November's statement charges October's interest on 2 November and November's on 2 December, each collected the same day.
  const inNovember = await s.get<Spending>('/api/finance/spending?month=2026-11&by=category')
  expect(inNovember).toMatchObject({ totalMinor: 15_321_09, groups: [{ name: 'Money & Taxes › Loan EMIs & interest', amountMinor: 15_321_09 }] })
  const inDecember = await s.get<Spending>('/api/finance/spending?month=2026-12&by=category')
  expect(inDecember).toMatchObject({ totalMinor: 13_273_97, groups: [{ name: 'Money & Taxes › Loan EMIs & interest', amountMinor: 13_273_97 }] })
})

test('the savings account\'s interest collection, naming the Overdraft loan\'s account number, pairs with the collection paid into the loan as a Transfer, so the interest counts once (TXN-18, TXN-34)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  await s.confirm()
  await s.uploads(madeUpHdfcStatement('50100000009914', '01/11/2026', '30/11/2026', 100_000_00, [{ date: '02/11/2026', narration: ['000000007702:Int.Coll:01-10-2026 to 31-10-2026'], minor: 15_321_09, out: true }], 10))
  await s.confirm('savings')
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.map((item) => item.kind)).not.toContain('finance.transfer')
  expect(await s.get<Spending>('/api/finance/spending?month=2026-11')).toMatchObject({ totalMinor: 15_321_09 })
})

type NetWorth = { totals: { currency: string; amountMinor: number }[] }

test('an other asset given ₹10,00,000 dated three months ago adds it to net worth on every day since, until a later value replaces it; a value dated earlier changes only the days from its own (TXN-39, acceptance 16, HLD-32)', async () => {
  const s = await start()
  const added = await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up gold', kind: 'other_asset', ownerId: s.ashaPerson, currency: 'INR' })))
  const { id }: { id: string } = await added.json()
  const values = (body: unknown) => s.app.request(`/api/finance/accounts/${id}/snapshots`, s.signedIn(jsonInit('POST', body)))
  const on = async (day: string) => (await s.get<NetWorth>(`/api/finance/net-worth?on=${day}`)).totals.find((t) => t.currency === 'INR')?.amountMinor ?? 0
  // Today is 6 December 2026.
  expect((await values({ onDate: '2026-09-06', amountMinor: 1_000_000_00 })).status).toBe(201)
  expect(await on('2026-09-05')).toBe(0)
  for (const day of ['2026-09-06', '2026-10-15', '2026-12-06']) expect(await on(day)).toBe(1_000_000_00)
  expect((await s.get<NetWorth>('/api/finance/net-worth')).totals).toEqual([{ currency: 'INR', amountMinor: 1_000_000_00 }])
  expect((await values({ onDate: '2026-11-01', amountMinor: 1_200_000_00 })).status).toBe(201)
  expect(await on('2026-10-31')).toBe(1_000_000_00)
  expect(await on('2026-11-01')).toBe(1_200_000_00)
  expect((await values({ onDate: '2026-08-01', amountMinor: 800_000_00 })).status).toBe(201)
  expect([await on('2026-08-01'), await on('2026-09-05'), await on('2026-09-06'), await on('2026-12-06')]).toEqual([800_000_00, 800_000_00, 1_000_000_00, 1_200_000_00])
  // The Account shows its newest value.
  expect(await s.account(id)).toMatchObject({ balanceMinor: 1_200_000_00, balanceOn: '2026-11-01' })
})

test('a value is refused for a day after today, a day that does not exist, or an amount that is not whole minor units; an Account the Member cannot see is no Account (TXN-39)', async () => {
  const s = await start()
  const added = await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up crypto', kind: 'other_asset', ownerId: s.ashaPerson, currency: 'INR' })))
  const { id }: { id: string } = await added.json()
  const values = (body: unknown, accountId = id) => s.app.request(`/api/finance/accounts/${accountId}/snapshots`, s.signedIn(jsonInit('POST', body)))
  for (const body of [{ onDate: '2026-12-07', amountMinor: 1 }, { onDate: '2026-02-30', amountMinor: 1 }, { onDate: '2026-12-01', amountMinor: 1.5 }, { onDate: '2026-12-01' }, []]) expect((await values(body)).status).toBe(400)
  expect((await values({ onDate: '2026-12-01', amountMinor: 1 }, 'no-such-account')).status).toBe(404)
})

test('a Private statement for the Almirah\'s joint Overdraft loan waits for its Owner, places nothing anyone else sees, and with "always for this Account" the next one goes on by itself (TXN-25, ADR 0003)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  // In two names, so the Almirah's, and never Private.
  const id = await s.confirm('overdraft_loan', null)
  s.clock.now = Date.parse('2027-01-10T10:00:00Z')
  // Emailed statements are Private: this one is held for Asha, and Ravi still sees November's limit only.
  await s.uploads(december!.pages, s.signedIn, true)
  const items = (await s.get<{ items: { id: string; kind: string }[] }>('/api/review')).items.filter((item) => item.kind === 'finance.statement-private')
  expect(items).toHaveLength(1)
  expect(await s.account(id, s.asRavi)).toMatchObject({ overdraft: { limitOn: '2026-12-02' } })
  expect((await s.app.request(`/api/finance/statements/review/${items[0]!.id}`, s.signedIn(jsonInit('POST', { choice: 'place', always: true })))).status).toBe(200)
  expect(await s.account(id, s.asRavi)).toMatchObject({ balanceOn: '2027-01-02', overdraft: { limitOn: '2027-01-02', interestMinor: 13_456_20 } })
  // The next month's, Private too, goes on by itself: the limit stepped down.
  s.clock.now = Date.parse('2027-02-10T10:00:00Z')
  const interest = '000000007702:Transfer Int.Coll:01-01-2027 to 31-0'
  await s.uploads(
    madeUpIciciOverdraft({ account: '000000007702', asOn: '02/02/2027', sanctionMinor: 3_000_000_00, limitMinor: 2_450_000_00, surplusMinor: 600_000_00, rate: '8.50', interestMinor: 12_987_01, savedMinor: 4_331_51, rows: [{ valueDate: '01-02-2027', date: '02-02-2027', remarks: interest, minor: 12_987_01, out: true }, { valueDate: '01-02-2027', date: '02-02-2027', remarks: interest, minor: 12_987_01, out: false }] }),
    s.signedIn,
    true,
  )
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.filter((item) => item.kind === 'finance.statement-private')).toEqual([])
  expect(await s.account(id, s.asRavi)).toMatchObject({ overdraft: { limitMinor: 2_450_000_00, limitOn: '2027-02-02', owedMinor: 1_850_000_00, availableMinor: 600_000_00 } })
})
