import { expect, test } from 'vitest'
import { viewerOf } from '../../core/people/viewer.ts'
import { madeUpPdf, startSignedIn } from '../../test-support.ts'
import { cdslCasPages, inMonth, liquidRedeemed, withoutTransactions } from './statements/cdsl-cas.fixture.ts'

// HLD-6, HLD-17, acceptance 2: a CDSL eCAS's own transactions, and the cost and return worked out from them.

type As = Awaited<ReturnType<typeof startSignedIn>>['signedIn']
type Not = { not: string }
interface Returns { units: string; cost: { minor: number; unknownUnits: string | null } | Not; gain: { minor: number } | Not; xirr: { rate: number; excluding: string | null } | Not; opening: { units: string; before: string | null } | null; derived: boolean }
interface Holding { id: string; name: string; units: string; valueMinor: number | null; returns: Returns }

// A year after the made-up eCAS's SIP instalment (5 October 2026), so a hand-worked XIRR is a plain ratio.
const AFTER_A_YEAR = Date.parse('2027-10-05T06:00:00Z')

async function start(now = AFTER_A_YEAR) {
  const clock = { now }
  const s = await startSignedIn(() => clock.now)
  const upload = async (as: As, pdf: Uint8Array) => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(pdf)], 'cas.pdf', { type: 'application/pdf' }))
    form.set('private', 'false')
    expect([200, 201]).toContain((await s.app.request('/api/documents', as({ method: 'POST', body: form }))).status)
    clock.now += 5 * 60_000
    await s.jobs.tick()
  }
  const holdings = async (as: As): Promise<Holding[]> => {
    const body: { groups: { holdings: Holding[] }[] } = await (await s.app.request('/api/finance/holdings', as())).json()
    return body.groups.flatMap((group) => group.holdings)
  }
  const holding = async (as: As, name: string) => (await holdings(as)).find((one) => one.name.startsWith(name))!
  const json = (method: string, body: unknown) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const me: { member: { personId: string } } = await (await s.app.request('/api/me', s.signedIn())).json()
  const ashaPerson = me.member.personId
  const seen = async (personId: string, table: string) => {
    const member = await s.db.selectFrom('member').select(['personId', 'role']).where('personId', '=', personId).executeTakeFirstOrThrow()
    return s.visibility.scoped<any>(await viewerOf(s.db, member)).selectFrom(table).selectAll().execute()
  }
  return { ...s, clock, upload, holdings, holding, json, ashaPerson, seen }
}

test('an eCAS gives its month\'s investment Transactions: demat credits and debits with no amount, fund purchases with theirs (HLD-6, acceptance 2)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  const foods = await s.holding(s.signedIn, 'MADE-UP FOODS')
  const flexi = await s.holding(s.signedIn, 'Made-up Flexi Cap')
  const transactions = async (id: string) => (await s.app.request(`/api/finance/holdings/${id}/transactions`, s.signedIn())).json()
  expect(await transactions(foods.id)).toEqual({
    transactions: [
      { id: expect.any(String), onDate: '2026-10-14', kind: 'in', units: '250.000', amountMinor: null, currency: 'INR', description: 'PAYOUT-CR CM SETT 2026101', note: null, source: 'statement' },
      { id: expect.any(String), onDate: '2026-10-21', kind: 'out', units: '50.000', amountMinor: null, currency: 'INR', description: 'PAYIN-DR CM SETT 2026105', note: null, source: 'statement' },
    ],
  })
  expect(await transactions(flexi.id)).toEqual({
    transactions: [{ id: expect.any(String), onDate: '2026-10-05', kind: 'buy', units: '50.631', amountMinor: 500_000, currency: 'INR', description: 'SIP Purchase-BSE - Instalment No - 7/120 Online', note: null, source: 'statement' }],
  })
})

test('units held before the oldest statement have no known cost: the cost known so far, "not known for N units", and no return (HLD-17)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  // 472.825 units were held before October: only the SIP's 50.631 have a cost.
  expect((await s.holding(s.signedIn, 'Made-up Flexi Cap')).returns).toEqual({
    units: 'statement',
    cost: { minor: 500_000, unknownUnits: '472.825' },
    gain: { not: 'Cost not known for 472.825 units, so no gain is shown.', because: 'unknown-cost' },
    xirr: { not: 'Cost not known for 472.825 units, so no return is shown.', because: 'unknown-cost' },
    opening: { units: '472.825', before: '2026-10-05' },
    derived: false,
    disagreesSince: null,
  })
  // A credit with no amount explains units but not their cost.
  expect((await s.holding(s.signedIn, 'MADE-UP FOODS')).returns).toMatchObject({ cost: { minor: 0, unknownUnits: '1200' }, opening: { units: '1000', before: '2026-10-14' } })
  // No transactions at all: nothing is known.
  expect((await s.holding(s.signedIn, 'MADE-UP INDUSTRIES')).returns).toMatchObject({ cost: { minor: 0, unknownUnits: '150' }, opening: { units: '150', before: null } })
})

test('a Member enters what the unexplained units cost, and the return is worked out; XIRR as worked by hand (HLD-17, acceptance 2)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  const flexi = await s.holding(s.signedIn, 'Made-up Flexi Cap')
  // ₹42,000.00 for the 472.825 units, on the day of the SIP: ₹47,000.00 in on one day, worth ₹51,699.13 (the statement's
  // value, no price yet) exactly a year later. By hand: 51,699.13 / 47,000.00 - 1 = 0.0999815 (9.998%).
  expect((await s.app.request(`/api/finance/holdings/${flexi.id}/cost`, s.signedIn(s.json('PUT', { units: '472.825', onDate: '2026-10-05', amountMinor: 4_200_000 })))).status).toBe(204)
  const returns = (await s.holding(s.signedIn, 'Made-up Flexi Cap')).returns
  expect(returns).toMatchObject({ units: 'statement', cost: { minor: 4_700_000, unknownUnits: null }, gain: { minor: 469_913 }, derived: false })
  expect('rate' in returns.xirr ? returns.xirr.rate : null).toBeCloseTo(0.0999815, 6)
  expect(returns.xirr).toMatchObject({ excluding: null })
})

test('a cost is checked: a real day, an amount, nothing else; an unknown Holding is 404', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  const flexi = await s.holding(s.signedIn, 'Made-up Flexi Cap')
  const put = (body: unknown) => s.app.request(`/api/finance/holdings/${flexi.id}/cost`, s.signedIn(s.json('PUT', body)))
  expect((await put({ units: '472.825', onDate: '2026-02-30', amountMinor: 100 })).status).toBe(400)
  expect((await put({ units: '472.825', onDate: '2026-10-05', amountMinor: -1 })).status).toBe(400)
  expect((await put({ units: '472.825', onDate: '2026-10-05', amountMinor: 100, extra: 1 })).status).toBe(400)
  expect((await s.app.request('/api/finance/holdings/no-such-holding/cost', s.signedIn(s.json('PUT', { units: '472.825', onDate: '2026-10-05', amountMinor: 100 })))).status).toBe(404)
})

test('a cost is for the exact lot the Holding shows, dated no later than its first Transaction; anything else is refused and nothing changes (review finding 5)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  const flexi = await s.holding(s.signedIn, 'Made-up Flexi Cap')
  const put = (body: unknown) => s.app.request(`/api/finance/holdings/${flexi.id}/cost`, s.signedIn(s.json('PUT', body)))
  // The units the screen showed are not the lot: refused, as the lot changed under it.
  expect((await put({ units: '523.456', onDate: '2026-10-05', amountMinor: 100 })).status).toBe(409)
  // After the first Transaction: those units were held before it.
  expect((await put({ units: '472.825', onDate: '2026-10-06', amountMinor: 100 })).status).toBe(409)
  expect((await s.holding(s.signedIn, 'Made-up Flexi Cap')).returns.cost).toEqual({ minor: 500_000, unknownUnits: '472.825' })
})

test('returns are per Viewer: another Member never sees a Private Account\'s Holdings, nor their Transactions or costs', async () => {
  const s = await start()
  const asRavi = await s.join()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  const flexi = await s.holding(s.signedIn, 'Made-up Flexi Cap')
  const accounts: { accounts: { id: string; kind: string }[] } = await (await s.app.request('/api/finance/accounts', s.signedIn())).json()
  for (const account of accounts.accounts.filter((one) => one.kind === 'investment')) {
    expect((await s.app.request(`/api/finance/accounts/${account.id}`, s.signedIn(s.json('PATCH', { private: true })))).status).toBe(200)
  }
  expect(await s.holdings(asRavi)).toEqual([])
  expect((await s.app.request(`/api/finance/holdings/${flexi.id}/transactions`, asRavi())).status).toBe(404)
  expect((await s.app.request(`/api/finance/holdings/${flexi.id}/cost`, asRavi(s.json('PUT', { units: '472.825', onDate: '2026-10-05', amountMinor: 100 })))).status).toBe(404)
})

test('a month whose statement is missing between two read ones withholds cost and return, in words (review finding 4)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  // December, with no November: what happened in November is not known.
  await s.upload(s.signedIn, await madeUpPdf(withoutTransactions(inMonth(cdslCasPages, '12', '31', 'Dec', 'AB00000003'))))
  const not = { not: 'No statement was read for 2026-11-01 to 2026-11-30, so its cost and return are not worked out.', because: 'gap' }
  expect((await s.holding(s.signedIn, 'Made-up Flexi Cap')).returns).toMatchObject({ cost: not, gain: not, xirr: not })
})

test('consecutive months that agree are read; a month whose units do not follow from the one before and its own transactions waits for its Owner (review finding 4)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  await s.upload(s.signedIn, await madeUpPdf(withoutTransactions(inMonth(cdslCasPages, '11', '30', 'Nov', 'AB00000002'))))
  expect((await s.holdings(s.signedIn)).map((holding) => holding.units)).toContain('1200.000')
  expect((await s.holding(s.signedIn, 'Made-up Flexi Cap')).returns.cost).toEqual({ minor: 500_000, unknownUnits: '472.825' })
  // December prints October's transactions again: 1,200 shares plus 250 less 50 is not the 1,200 it says are held.
  await s.upload(s.signedIn, await madeUpPdf(inMonth(cdslCasPages, '12', '31', 'Dec', 'AB00000003')))
  const items: { items: { id: string; kind: string }[] } = await (await s.app.request('/api/review', s.signedIn())).json()
  expect(items.items.map((item) => item.kind)).toEqual(['finance.statement-unread'])
  const view: { reason: string | null } = await (await s.app.request(`/api/finance/review/${items.items[0]!.id}`, s.signedIn())).json()
  expect(view.reason).toBe('A holding\'s units do not follow from the month before and this month\'s transactions.')
})

test('a fund redeemed whole keeps its sale, on the folio that held it the month before; with no month before, its Owner is asked (review finding 6)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(withoutTransactions(cdslCasPages)))
  await s.upload(s.signedIn, await madeUpPdf(liquidRedeemed(withoutTransactions(inMonth(cdslCasPages, '11', '30', 'Nov', 'AB00000002'), { funds: false }))))
  const sales = (await s.seen(s.ashaPerson, 'investment_transaction')).filter((row) => row.kind === 'sell')
  expect(sales).toEqual([expect.objectContaining({ units: '12.345', amount_minor: 2_469_000, folio: '9100000001' })])

  const fresh = await start()
  await fresh.upload(fresh.signedIn, await madeUpPdf(liquidRedeemed(cdslCasPages)))
  const items: { items: { kind: string }[] } = await (await fresh.app.request('/api/review', fresh.signedIn())).json()
  expect(items.items.map((item) => item.kind)).toEqual(['finance.statement-unread'])
})
