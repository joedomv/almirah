import { describe, expect, test } from 'vitest'
import { viewerOf } from '../../core/people/viewer.ts'
import { connectIndmoney, createFakeIndmoney, jsonInit, startSignedIn, type FakeHolding } from '../../test-support.ts'
import { FROM_TRANSACTIONS } from './investments.ts'
import type { Tables } from './schema/tables.ts'
import { setOf } from './statements/holdings.ts'
import { usInstrument } from './us-stocks.ts'

// HLD-24 to HLD-28 and acceptance 9 and 10 of the Holdings spec: the INDmoney Cross-check, against a fake INDmoney shaped
// as issue #21 recorded it. Every name and figure is made up.

type As = (init?: RequestInit) => RequestInit
/** A JSON answer, read as the type the test expects of it. */
const bodyOf = async <T,>(res: Response | Promise<Response>): Promise<T> => (await res).json()
interface Check {
  id: string
  name: string
  assetType: string
  status: string
  theirs: { units: string | null; valueMinor: number }
  ours: { units: string | null; valueMinor: number | null } | null
  itemId: string | null
}

async function start() {
  const indmoney = createFakeIndmoney()
  const s = await startSignedIn(undefined, undefined, 'https://almirah.example.test', undefined, undefined, undefined, indmoney.fetch)
  const ravi = await s.join('Ravi Example', 'ravi@example.test', 'full')
  const personOf = async (as: As) => (await bodyOf<{ member: { personId: string } }>(s.app.request('/api/me', as()))).member.personId
  const asha = await personOf(s.signedIn)
  const raviId = await personOf(ravi)
  const writer = async (personId: string) => s.visibility.scoped<Tables>(await viewerOf(s.db, { personId, role: 'full' }))
  /** An Account of `owner`'s, open to the family unless `private`. */
  const account = async (as: As, owner: string, name: string, kind = 'investment', currency = 'INR') => {
    const res = await s.app.request('/api/finance/accounts', as(jsonInit('POST', { name, kind, currency, ownerId: owner, private: false })))
    expect(res.status).toBe(201)
    return (await bodyOf<{ id: string }>(res)).id
  }
  /** Holdings read from a (made-up) statement on a day, valued as it states. */
  const held = async (owner: string, accountId: string, onDate: string, holdings: { isin: string; name: string; units: string; valueMinor: number; assetClass?: 'equity' | 'mutual_fund' }[]) =>
    (await writer(owner)).transaction((write) =>
      setOf(write, accountId, { onDate, valueMinor: holdings.reduce((sum, h) => sum + h.valueMinor, 0), holdings: holdings.map((h) => ({ assetClass: 'mutual_fund' as const, ...h })) }, { documentId: null, hash: `made-up ${accountId} ${onDate}` }, null),
    )
  /** A US stock worked out from INDmoney's emails, not yet checked (#58). */
  const fromEmails = async (owner: string, accountId: string, ticker: string, units: string, onDate: string) =>
    (await writer(owner)).transaction(async (write) => {
      const instrumentId = await usInstrument(write, ticker)
      const setId = crypto.randomUUID()
      await write.insert('holding_set', { id: setId, account_id: accountId, on_date: onDate, value_minor: 0, snapshot_id: null, document_id: null, statement_key: null, content_hash: FROM_TRANSACTIONS, from_date: null })
      await write.insert('holding', { id: crypto.randomUUID(), set_id: setId, instrument_id: instrumentId, label: ticker, units, folio: null, value_minor: null, invested_minor: null })
    })
  const run = async () => {
    for (let i = 0; i < 3; i++) await s.jobs.tick()
  }
  const nextDay = async () => {
    s.clock.now += 24 * 60 * 60 * 1000
    await run()
  }
  const checks = async (as: As) => bodyOf<{ checks: Check[]; choices: { id: string; name: string }[] }>(s.app.request('/api/finance/cross-checks', as()))
  const items = async (as: As) => (await bodyOf<{ items: { id: string; kind: string }[] }>(s.app.request('/api/review', as()))).items.filter((item) => item.kind.startsWith('finance.cross-check'))
  const connect = (as: As, account_: string) => connectIndmoney(s.app, indmoney, as, account_)
  return { ...s, indmoney, ravi, asha, raviId, writer, account, held, fromEmails, run, nextDay, checks, items, connect }
}

const fund = (name: string, units: number, rupees: number, code = 1001): FakeHolding => ({ investment_code: code, investment: name, asset_type: 'MF', assetclass_l2: 'Equity', total_units: units, market_value: rupees, invested_amount: 1, unit_price: 1, broker: 'made-up' })

describe('comparing holdings (HLD-24, HLD-25, HLD-28)', () => {
  test('acceptance 9: a unit difference raises a Review item for the connected Member only, showing both figures', async () => {
    const s = await start()
    // A shared Account of Asha's: Ravi sees its Holdings, but the Cross-check is Asha's alone.
    const demat = await s.account(s.signedIn, s.asha, 'Made-up demat')
    await s.held(s.asha, demat, '2026-01-31', [{ isin: 'INF9MU990013', name: 'MADE-UP FLEXI CAP FUND - DIRECT PLAN - GROWTH', units: '100.500', valueMinor: 1_234_567 }])
    s.indmoney.hold('asha', 'MF', [fund('Made-up Flexi Cap Fund Direct Growth', 99.5, 12_345.67)])
    await s.connect(s.signedIn, 'asha')
    await s.run()

    const mine = await s.items(s.signedIn)
    expect(mine.map((item) => item.kind)).toEqual(['finance.cross-check'])
    const [check] = (await s.checks(s.signedIn)).checks
    expect(check).toMatchObject({ status: 'differs', theirs: { units: '99.5', valueMinor: 1_234_567 }, ours: { units: '100.500', valueMinor: 1_234_567 }, itemId: mine[0]!.id })
    expect(await s.items(s.ravi)).toEqual([])
    expect((await s.checks(s.ravi)).checks).toEqual([])
    // Raised once: the next day, with the same figures, no second item.
    await s.nextDay()
    expect(await s.items(s.signedIn)).toHaveLength(1)
    // Once the figures agree, the item goes.
    s.indmoney.hold('asha', 'MF', [fund('Made-up Flexi Cap Fund Direct Growth', 100.5, 12_345.67)])
    await s.nextDay()
    expect(await s.items(s.signedIn)).toEqual([])
    expect((await s.checks(s.signedIn)).checks[0]).toMatchObject({ status: 'agrees', itemId: null })
  })

  test('a value difference counts above 1% or ₹500, whichever is larger', async () => {
    const s = await start()
    const demat = await s.account(s.signedIn, s.asha, 'Made-up demat')
    await s.held(s.asha, demat, '2026-01-31', [
      { isin: 'INF9MU990021', name: 'MADE-UP SMALL FUND', units: '10', valueMinor: 1_000_000 },
      { isin: 'INF9MU990039', name: 'MADE-UP LARGE FUND', units: '10', valueMinor: 10_000_000 },
    ])
    // ₹10,000 off by ₹499 (under ₹500); ₹1,00,000 off by ₹999 (under 1%).
    s.indmoney.hold('asha', 'MF', [fund('Made-up Small Fund', 10, 10_499, 1), fund('Made-up Large Fund', 10, 100_999, 2)])
    await s.connect(s.signedIn, 'asha')
    await s.run()
    expect(await s.items(s.signedIn)).toEqual([])
    // ₹501 and ₹1,001 off: both differ.
    s.indmoney.hold('asha', 'MF', [fund('Made-up Small Fund', 10, 10_501, 1), fund('Made-up Large Fund', 10, 101_001, 2)])
    await s.nextDay()
    expect(await s.items(s.signedIn)).toHaveLength(2)
  })

  test('a US stock is matched by its ticker, and agreeing units confirm units worked out from emails (never correct them)', async () => {
    const s = await start()
    const us = await s.account(s.signedIn, s.asha, 'INDmoney US stocks', 'investment', 'USD')
    await s.fromEmails(s.asha, us, 'MUPX', '1.612947', '2026-03-02')
    const unitsOf = async () => (await bodyOf<{ groups: { holdings: { name: string; units: string; returns: { units: string } }[] }[] }>(s.app.request('/api/finance/holdings', s.signedIn()))).groups.flatMap((g) => g.holdings).find((h) => h.name === 'MUPX')!
    expect((await unitsOf()).returns.units).toBe('unchecked')

    // Disagreeing: a Review item; the units stay as the emails made them.
    s.indmoney.hold('asha', 'US_STOCK', [{ investment_code: 'MUPX', investment: 'Made-up Paper Inc', asset_type: 'US_STOCK', total_units: 1.6, market_value: 13_000, current_value_usd: 150 }])
    await s.connect(s.signedIn, 'asha')
    await s.run()
    expect(await unitsOf()).toMatchObject({ units: '1.612947', returns: { units: 'unchecked' } })
    expect(await s.items(s.signedIn)).toHaveLength(1)

    s.indmoney.hold('asha', 'US_STOCK', [{ investment_code: 'MUPX', investment: 'Made-up Paper Inc', asset_type: 'US_STOCK', total_units: 1.612947, market_value: 13_000, current_value_usd: 150 }])
    await s.nextDay()
    expect(await unitsOf()).toMatchObject({ units: '1.612947', returns: { units: 'confirmed' } })
    expect(await s.items(s.signedIn)).toEqual([])
  })

  test('a holding that matches nothing, or several, raises "could not be matched"; the Member\'s choice is remembered for its code', async () => {
    const s = await start()
    const one = await s.account(s.signedIn, s.asha, 'Made-up demat one')
    const two = await s.account(s.signedIn, s.asha, 'Made-up demat two')
    await s.held(s.asha, one, '2026-01-31', [{ isin: 'INF9MU990047', name: 'MADE-UP INDEX FUND - DIRECT PLAN', units: '5', valueMinor: 500_000 }])
    await s.held(s.asha, two, '2026-01-31', [{ isin: 'INF9MU990054', name: 'MADE-UP INDEX FUND DIRECT', units: '5', valueMinor: 500_000 }])
    // Ravi's own fund of that name is never a match for Asha's INDmoney.
    const ravis = await s.account(s.ravi, s.raviId, 'Ravi made-up demat')
    await s.held(s.raviId, ravis, '2026-01-31', [{ isin: 'INF9MU990062', name: 'MADE-UP MIDCAP FUND', units: '7', valueMinor: 700_000 }])
    s.indmoney.hold('asha', 'MF', [fund('Made-up Index Fund Direct Plan', 5, 5_000, 7), fund('Made-up Midcap Fund', 7, 7_000, 8)])
    await s.connect(s.signedIn, 'asha')
    await s.run()

    const waiting = await s.items(s.signedIn)
    expect(waiting.map((item) => item.kind)).toEqual(['finance.cross-check-unmatched', 'finance.cross-check-unmatched'])
    const { checks, choices } = await s.checks(s.signedIn)
    expect(checks.map((check) => check.status)).toEqual(['unmatched', 'unmatched'])
    // Only Asha's own Holdings are offered.
    expect(choices.map((choice) => choice.name).sort()).toEqual(['MADE-UP INDEX FUND - DIRECT PLAN (Made-up demat one)', 'MADE-UP INDEX FUND DIRECT (Made-up demat two)'])
    expect(JSON.stringify(await s.checks(s.signedIn))).not.toContain('MIDCAP FUND (')

    const index = checks.find((check) => check.name === 'Made-up Index Fund Direct Plan')!
    const midcap = checks.find((check) => check.name === 'Made-up Midcap Fund')!
    const choose = (id: string, targetId: string | null, as: As = s.signedIn) => s.app.request(`/api/finance/cross-checks/${id}`, as(jsonInit('POST', { targetId })))
    expect((await choose(index.id, 'made-up')).status).toBe(400)
    expect((await choose(index.id, choices[0]!.id, s.ravi)).status).toBe(404)
    expect((await choose(index.id, choices.find((c) => c.name.includes('demat one'))!.id)).status).toBe(200)
    expect((await choose(midcap.id, null)).status).toBe(200)
    expect(await s.items(s.signedIn)).toEqual([])

    // Remembered: the next day the chosen one is compared, and agrees; the one not in the Almirah is left alone.
    await s.nextDay()
    expect(await s.items(s.signedIn)).toEqual([])
    expect((await s.checks(s.signedIn)).checks.map((check) => check.status).sort()).toEqual(['agrees', 'not held'])
  })
})

describe('EPF, NPS and PPF (HLD-26)', () => {
  test('acceptance 10: an INDmoney EPF value becomes a Balance snapshot marked "from INDmoney", and no Transaction or Holding changes', async () => {
    const s = await start()
    const epf = await s.account(s.signedIn, s.asha, 'Made-up EPF', 'retirement')
    const demat = await s.account(s.signedIn, s.asha, 'Made-up demat')
    await s.held(s.asha, demat, '2026-01-31', [{ isin: 'INF9MU990070', name: 'MADE-UP BOND FUND', units: '3', valueMinor: 300_000 }])
    const counts = async () => {
      const read = await s.writer(s.asha)
      return Promise.all((['transaction', 'holding', 'holding_set', 'investment_transaction', 'instrument', 'account'] as const).map(async (table) => (await read.selectFrom(table).select('id').execute()).length))
    }
    const before = await counts()
    s.indmoney.hold('asha', 'EPF', [{ investment_code: 'EPF-MADE-UP', investment: 'Employee Provident Fund', asset_type: 'EPF', market_value: 234_567.89 }])
    s.indmoney.hold('asha', 'MF', [fund('Made-up Bond Fund', 2, 2_000)])
    await s.connect(s.signedIn, 'asha')
    await s.run()
    await s.run()

    const snapshots = await (await s.writer(s.asha)).selectFrom('balance_snapshot').select(['account_id', 'amount_minor', 'source', 'on_date']).where('account_id', '=', epf).execute()
    expect(snapshots).toEqual([{ account_id: epf, amount_minor: 23_456_789, source: 'indmoney', on_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }])
    expect(await counts()).toEqual(before)
    // The Holding INDmoney disagreed with is as the statement said.
    const holding = await (await s.writer(s.asha)).selectFrom('holding').select('units').execute()
    expect(holding).toEqual([{ units: '3' }])
    // And the Account is valued from it.
    const accounts = (await bodyOf<{ accounts: { id: string; balanceMinor: number | null }[] }>(s.app.request('/api/finance/accounts', s.signedIn()))).accounts
    expect(accounts.find((a) => a.id === epf)?.balanceMinor).toBe(23_456_789)
  })

  test('with two EPF Accounts the value is not placed: it is "could not be matched", until the Member says which', async () => {
    const s = await start()
    await s.account(s.signedIn, s.asha, 'Made-up EPF one', 'retirement')
    const second = await s.account(s.signedIn, s.asha, 'Made-up EPF two', 'retirement')
    s.indmoney.hold('asha', 'EPF', [{ investment_code: 'EPF-MADE-UP', investment: 'Employee Provident Fund', asset_type: 'EPF', market_value: 1_234.5 }])
    await s.connect(s.signedIn, 'asha')
    await s.run()
    const { checks } = await s.checks(s.signedIn)
    expect(checks).toMatchObject([{ status: 'unmatched' }])
    expect((await s.app.request(`/api/finance/cross-checks/${checks[0]!.id}`, s.signedIn(jsonInit('POST', { targetId: second })))).status).toBe(200)
    await s.nextDay()
    const snapshots = await (await s.writer(s.asha)).selectFrom('balance_snapshot').select(['account_id', 'amount_minor']).where('source', '=', 'indmoney').execute()
    expect(snapshots).toEqual([{ account_id: second, amount_minor: 123_450 }])
  })
})
