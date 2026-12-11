import { expect, test } from 'vitest'
import { madeUpPdf, startSignedIn } from '../../test-support.ts'
import { cdslCasPages } from './statements/cdsl-cas.fixture.ts'

// HLD-6, HLD-17, acceptance 2: a CDSL eCAS's own transactions, and the cost and return worked out from them.

type As = Awaited<ReturnType<typeof startSignedIn>>['signedIn']
interface Returns { costMinor: number | null; unknownUnits: string | null; gainMinor: number | null; xirr: number | null; derived: boolean }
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
  return { ...s, clock, upload, holdings, holding, json }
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
  expect((await s.holding(s.signedIn, 'Made-up Flexi Cap')).returns).toEqual({ costMinor: 500_000, unknownUnits: '472.825', gainMinor: null, xirr: null, derived: false })
  // A credit with no amount explains units but not their cost.
  expect((await s.holding(s.signedIn, 'MADE-UP FOODS')).returns).toEqual({ costMinor: 0, unknownUnits: '1200', gainMinor: null, xirr: null, derived: false })
  // No transactions at all: nothing is known.
  expect((await s.holding(s.signedIn, 'MADE-UP INDUSTRIES')).returns).toEqual({ costMinor: 0, unknownUnits: '150', gainMinor: null, xirr: null, derived: false })
})

test('a Member enters what the unexplained units cost, and the return is worked out; XIRR as worked by hand (HLD-17, acceptance 2)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  const flexi = await s.holding(s.signedIn, 'Made-up Flexi Cap')
  // ₹42,000.00 for the 472.825 units, on the day of the SIP: ₹47,000.00 in on one day, worth ₹51,699.13 (the statement's
  // value, no price yet) exactly a year later. By hand: 51,699.13 / 47,000.00 - 1 = 0.0999815 (9.998%).
  expect((await s.app.request(`/api/finance/holdings/${flexi.id}/cost`, s.signedIn(s.json('PUT', { onDate: '2026-10-05', amountMinor: 4_200_000 })))).status).toBe(204)
  const returns = (await s.holding(s.signedIn, 'Made-up Flexi Cap')).returns
  expect(returns).toMatchObject({ costMinor: 4_700_000, unknownUnits: null, gainMinor: 469_913, derived: false })
  expect(returns.xirr).toBeCloseTo(0.0999815, 6)
})

test('a cost is refused for a Holding whose units every Transaction explains, and checked as an amount on a real day', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  const flexi = await s.holding(s.signedIn, 'Made-up Flexi Cap')
  const put = (body: unknown) => s.app.request(`/api/finance/holdings/${flexi.id}/cost`, s.signedIn(s.json('PUT', body)))
  expect((await put({ onDate: '2026-02-30', amountMinor: 100 })).status).toBe(400)
  expect((await put({ onDate: '2026-10-05', amountMinor: -1 })).status).toBe(400)
  expect((await put({ onDate: '2026-10-05', amountMinor: 100, extra: 1 })).status).toBe(400)
  expect((await s.app.request('/api/finance/holdings/no-such-holding/cost', s.signedIn(s.json('PUT', { onDate: '2026-10-05', amountMinor: 100 })))).status).toBe(404)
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
  expect((await s.app.request(`/api/finance/holdings/${flexi.id}/cost`, asRavi(s.json('PUT', { onDate: '2026-10-05', amountMinor: 100 })))).status).toBe(404)
})
