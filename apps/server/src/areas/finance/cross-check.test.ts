import type { Kysely } from 'kysely'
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
  const account = async (as: As, owner: string, name: string, kind = 'investment', currency = 'INR', isPrivate = false) => {
    const res = await s.app.request('/api/finance/accounts', as(jsonInit('POST', { name, kind, currency, ownerId: owner, private: isPrivate })))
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
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(s.clock.now)
  const db: Kysely<any> = s.db // Finance's tables are not in the core's type
  /** A current price for the Instrument with this ISIN, from no feed (so never stale), on today. */
  const priced = async (isin: string, price: string) => {
    const instrument = await db.selectFrom('instrument').select('id').where('isin', '=', isin).executeTakeFirstOrThrow()
    await db.insertInto('price').values({ id: crypto.randomUUID(), instrument_id: instrument.id, on_date: today(), price, source: 'nse' }).onConflict((oc) => oc.columns(['instrument_id', 'on_date']).doNothing()).execute()
  }
  return { ...s, indmoney, ravi, asha, raviId, writer, account, held, fromEmails, run, nextDay, checks, items, connect, today, db, priced }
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
    // Compared only at a current price (review finding 9): ₹1,000 and ₹10,000 a unit today.
    await s.priced('INF9MU990021', '1000.00')
    await s.priced('INF9MU990039', '10000.00')
    // ₹10,000 off by ₹499 (under ₹500); ₹1,00,000 off by ₹999 (under 1%).
    s.indmoney.hold('asha', 'MF', [fund('Made-up Small Fund', 10, 10_499, 1), fund('Made-up Large Fund', 10, 100_999, 2)])
    await s.connect(s.signedIn, 'asha')
    await s.run()
    expect(await s.items(s.signedIn)).toEqual([])
    // ₹501 and ₹1,001 off: both differ.
    s.indmoney.hold('asha', 'MF', [fund('Made-up Small Fund', 10, 10_501, 1), fund('Made-up Large Fund', 10, 101_001, 2)])
    await s.priced('INF9MU990021', '1000.00')
    await s.priced('INF9MU990039', '10000.00')
    s.clock.now += 24 * 60 * 60 * 1000
    await s.priced('INF9MU990021', '1000.00')
    await s.priced('INF9MU990039', '10000.00')
    await s.run()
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
    // Asha's own Private EPF Account: the only kind an imported value goes on by itself (review finding 3).
    const epf = await s.account(s.signedIn, s.asha, 'Made-up EPF', 'retirement', 'INR', true)
    const demat = await s.account(s.signedIn, s.asha, 'Made-up demat')
    await s.held(s.asha, demat, '2026-01-31', [{ isin: 'INF9MU990070', name: 'MADE-UP BOND FUND', units: '3', valueMinor: 300_000 }])
    // Review finding 15: every row of every table INDmoney must not write, whole, not only how many.
    const counts = () => Promise.all(['transaction', 'holding', 'holding_set', 'investment_transaction', 'instrument', 'account', 'transaction_capture', 'units_check'].map((table) => s.db.selectFrom(table).selectAll().orderBy('id').execute()))
    await s.db.insertInto('transaction').values({ id: crypto.randomUUID(), account_id: demat, on_date: '2026-01-05', amount_minor: 12_345, currency: 'INR', direction: 'debit', status: 'provisional' }).execute()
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
    await s.account(s.signedIn, s.asha, 'Made-up EPF one', 'retirement', 'INR', true)
    const second = await s.account(s.signedIn, s.asha, 'Made-up EPF two', 'retirement', 'INR', true)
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

describe('review of #59', () => {
  const epfAt = (rupees: number, name = 'Employee Provident Fund'): FakeHolding[] => [{ investment_code: 'EPF-MADE-UP', investment: name, asset_type: 'EPF', market_value: rupees }]
  const snapshotsOf = (s: Awaited<ReturnType<typeof start>>, accountId: string) => s.db.selectFrom('balance_snapshot').select(['amount_minor', 'source', 'on_date']).where('account_id', '=', accountId).orderBy('id').execute()

  test('finding 3: an imported value on an Account others see waits for the Member, as a Private statement does; placed always, it goes on by itself', async () => {
    const s = await start()
    const shared = await s.account(s.signedIn, s.asha, 'Made-up EPF', 'retirement', 'INR', false)
    s.indmoney.hold('asha', 'EPF', epfAt(1_000.5))
    await s.connect(s.signedIn, 'asha')
    await s.run()
    expect(await snapshotsOf(s, shared)).toEqual([])
    const held = (await bodyOf<{ items: { id: string; kind: string }[] }>(s.app.request('/api/review', s.signedIn()))).items.filter((item) => item.kind === 'finance.statement-private')
    expect(held).toHaveLength(1)
    expect((await bodyOf<{ items: { kind: string }[] }>(s.app.request('/api/review', s.ravi()))).items.filter((item) => item.kind === 'finance.statement-private')).toEqual([])
    // Asha places it, and says always for this Account.
    const res = await s.app.request(`/api/finance/statements/review/${held[0]!.id}`, s.signedIn(jsonInit('POST', { choice: 'place', always: true })))
    expect(res.status).toBe(200)
    expect(await snapshotsOf(s, shared)).toEqual([{ amount_minor: 100_050, source: 'indmoney', on_date: s.today() }])
    s.indmoney.hold('asha', 'EPF', epfAt(1_100.5))
    await s.nextDay()
    expect((await snapshotsOf(s, shared)).map((row) => row.amount_minor)).toEqual([100_050, 110_050])
    expect((await bodyOf<{ items: { kind: string }[] }>(s.app.request('/api/review', s.signedIn()))).items.filter((item) => item.kind === 'finance.statement-private')).toEqual([])
  })

  test('finding 7: "NPS Tier 2", or an Account in another currency, is never chosen by itself; a USD Account cannot be chosen at all', async () => {
    const s = await start()
    const tier = await s.account(s.signedIn, s.asha, 'Made-up NPS Tier 2', 'retirement', 'INR', true)
    const dollars = await s.account(s.signedIn, s.asha, 'Made-up EPF abroad', 'retirement', 'USD', true)
    s.indmoney.hold('asha', 'NPS', [{ investment_code: 'NPS-MADE-UP', investment: 'National Pension System', asset_type: 'NPS', market_value: 2_000 }])
    s.indmoney.hold('asha', 'EPF', epfAt(3_000))
    await s.connect(s.signedIn, 'asha')
    await s.run()
    const { checks, choices } = await s.checks(s.signedIn)
    expect(checks.map((check) => check.status)).toEqual(['unmatched', 'unmatched'])
    expect(choices.map((choice) => choice.id)).toEqual([tier])
    const epf = checks.find((check) => check.assetType === 'EPF')!
    expect((await s.app.request(`/api/finance/cross-checks/${epf.id}`, s.signedIn(jsonInit('POST', { targetId: dollars })))).status).toBe(400)
    expect(await s.db.selectFrom('balance_snapshot').selectAll().where('source', '=', 'indmoney').execute()).toEqual([])
  })

  test('finding 8: on one day a value the Member entered wins over an imported one, in Accounts and net worth; the import is kept and shown', async () => {
    const s = await start()
    const epf = await s.account(s.signedIn, s.asha, 'Made-up EPF', 'retirement', 'INR', true)
    expect((await s.app.request(`/api/finance/accounts/${epf}/snapshots`, s.signedIn(jsonInit('POST', { onDate: s.today(), amountMinor: 222_222 })))).status).toBe(201)
    s.indmoney.hold('asha', 'EPF', epfAt(3_333.33))
    await s.connect(s.signedIn, 'asha')
    await s.run()
    const account = (await bodyOf<{ accounts: { id: string; balanceMinor: number | null; fromIndmoney: { amountMinor: number; onDate: string } | null }[] }>(s.app.request('/api/finance/accounts', s.signedIn()))).accounts.find((a) => a.id === epf)!
    expect(account).toMatchObject({ balanceMinor: 222_222, fromIndmoney: { amountMinor: 333_333, onDate: s.today() } })
    expect((await bodyOf<{ totalMinor: number }>(s.app.request(`/api/finance/net-worth?persons=${s.asha}`, s.signedIn()))).totalMinor).toBe(222_222)
  })

  test('finding 9: value is compared only at a current price, and in the Home currency whatever it is', async () => {
    const s = await start()
    const demat = await s.account(s.signedIn, s.asha, 'Made-up demat')
    await s.held(s.asha, demat, '2026-01-31', [{ isin: 'INF9MU990088', name: 'MADE-UP OLD FUND', units: '10', valueMinor: 100_000 }])
    // Valued from an old statement: ₹1,000; INDmoney says ₹9,000. No price, so no value alert.
    s.indmoney.hold('asha', 'MF', [fund('Made-up Old Fund', 10, 9_000)])
    await s.connect(s.signedIn, 'asha')
    await s.run()
    expect(await s.items(s.signedIn)).toEqual([])
    // A USD Home: ₹9,000 at 90 to the dollar is $100.00, the Holding $100.00 at today's price: they agree. At ₹18,000 they do not.
    await s.db.updateTable('almirah').set({ home_currency: 'USD' }).execute()
    await s.db.insertInto('fx_rate').values({ id: crypto.randomUUID(), currency: 'USD', on_date: '2026-01-01', rate: '90', source: 'rbi' }).execute()
    s.clock.now += 24 * 60 * 60 * 1000
    await s.priced('INF9MU990088', '900.00')
    await s.run()
    expect(await s.items(s.signedIn)).toEqual([])
    s.indmoney.hold('asha', 'MF', [fund('Made-up Old Fund', 10, 18_000)])
    s.clock.now += 24 * 60 * 60 * 1000
    await s.priced('INF9MU990088', '900.00')
    await s.run()
    expect((await s.items(s.signedIn)).map((item) => item.kind)).toEqual(['finance.cross-check'])
  })

  test('finding 10: agreement confirms as of the day it was seen; a later disagreement with no trade between says "INDmoney disagrees since", withholds XIRR, and keeps the history', async () => {
    const s = await start()
    const us = await s.account(s.signedIn, s.asha, 'INDmoney US stocks', 'investment', 'USD', true)
    await s.fromEmails(s.asha, us, 'MUPX', '1.612947', '2026-03-02')
    const holding = async () => (await bodyOf<{ groups: { holdings: { name: string; returns: { units: string; disagreesSince: string | null; xirr: { not?: string } } }[] }[] }>(s.app.request('/api/finance/holdings', s.signedIn()))).groups.flatMap((g) => g.holdings).find((h) => h.name === 'MUPX')!
    const us_ = (units: number): FakeHolding[] => [{ investment_code: 'MUPX', investment: 'Made-up Paper Inc', asset_type: 'US_STOCK', total_units: units, market_value: 13_000 }]
    s.indmoney.hold('asha', 'US_STOCK', us_(1.612947))
    await s.connect(s.signedIn, 'asha')
    await s.run()
    expect((await holding()).returns).toMatchObject({ units: 'confirmed', disagreesSince: null })
    const agreedOn = s.today()
    s.indmoney.hold('asha', 'US_STOCK', us_(1.5))
    await s.nextDay()
    const since = s.today()
    await s.nextDay()
    expect((await holding()).returns).toMatchObject({ units: 'unchecked', disagreesSince: since, xirr: { not: `INDmoney disagrees with these units since ${since}.` } })
    const history = await s.db.selectFrom('units_check').select(['on_date', 'units', 'source']).orderBy('on_date').orderBy('id').execute()
    expect(history[0]).toEqual({ on_date: agreedOn, units: '1.612947', source: 'cross-check' })
    expect(history.some((row) => row.units === '1.5' && row.on_date === since)).toBe(true)
  })

  test('finding 11: a US ticker never matches an Indian Instrument, nor a fund an equity of the same name, automatically or by choice', async () => {
    const s = await start()
    const demat = await s.account(s.signedIn, s.asha, 'Made-up demat')
    await s.held(s.asha, demat, '2026-01-31', [{ isin: 'INE9MU990096', name: 'MADE-UP TWINS LIMITED', units: '4', valueMinor: 40_000, assetClass: 'equity' }])
    await s.db.updateTable('instrument').set({ ticker: 'MUTW', exchange: 'NSE' }).where('isin', '=', 'INE9MU990096').execute()
    s.indmoney.hold('asha', 'US_STOCK', [{ investment_code: 'MUTW', investment: 'Made-up Twins Corp', asset_type: 'US_STOCK', total_units: 4, market_value: 400 }])
    s.indmoney.hold('asha', 'MF', [fund('Made-up Twins Limited', 4, 400, 21)])
    await s.connect(s.signedIn, 'asha')
    await s.run()
    const { checks } = await s.checks(s.signedIn)
    expect(checks.map((check) => check.status)).toEqual(['unmatched', 'unmatched'])
    const instrument = await s.db.selectFrom('instrument').select('id').where('isin', '=', 'INE9MU990096').executeTakeFirstOrThrow()
    for (const check of checks) expect((await s.app.request(`/api/finance/cross-checks/${check.id}`, s.signedIn(jsonInit('POST', { targetId: instrument.id })))).status).toBe(400)
  })

  test('finding 12: an item whose finding changes kind is replaced, and one whose code INDmoney no longer lists is retired', async () => {
    const s = await start()
    const demat = await s.account(s.signedIn, s.asha, 'Made-up demat')
    await s.held(s.asha, demat, '2026-01-31', [{ isin: 'INF9MU990104', name: 'MADE-UP SHIFTING FUND', units: '5', valueMinor: 50_000 }])
    s.indmoney.hold('asha', 'MF', [fund('Made-up Shifting Fund', 6, 500, 31)])
    await s.connect(s.signedIn, 'asha')
    await s.run()
    expect((await s.items(s.signedIn)).map((item) => item.kind)).toEqual(['finance.cross-check'])
    // INDmoney renames it: it now matches nothing, so the difference item gives way to a "could not be matched" one.
    s.indmoney.hold('asha', 'MF', [fund('Made-up Renamed Fund', 6, 500, 31)])
    await s.nextDay()
    expect((await s.items(s.signedIn)).map((item) => item.kind)).toEqual(['finance.cross-check-unmatched'])
    // INDmoney stops listing it: the item goes.
    s.indmoney.hold('asha', 'MF', [])
    await s.nextDay()
    expect(await s.items(s.signedIn)).toEqual([])
    expect((await s.checks(s.signedIn)).checks.map((check) => check.status)).toEqual(['gone'])
  })
})

test('finding 15: the table rule alone keeps INDmoney\'s connection, findings and items from every other Member, a Guardian included, read directly as they would be', async () => {
  const s = await start()
  const demat = await s.account(s.signedIn, s.asha, 'Made-up demat', 'investment', 'INR', true)
  await s.held(s.asha, demat, '2026-01-31', [{ isin: 'INF9MU990112', name: 'MADE-UP GUARDED FUND', units: '3', valueMinor: 30_000 }])
  s.indmoney.hold('asha', 'MF', [fund('Made-up Guarded Fund', 4, 400, 41), fund('Made-up Unknown Fund', 1, 100, 42)])
  await s.connect(s.signedIn, 'asha')
  await s.run()
  // Ravi is Asha's Guardian: he sees her Private Account (ADR 0004), but nothing of her INDmoney.
  await s.db.insertInto('guardian').values({ id: crypto.randomUUID(), person_id: s.asha, guardian_id: s.raviId }).execute()
  const asRavi = s.visibility.scoped<Tables & { indmoney_connection: { id: string } }>(await viewerOf(s.db, { personId: s.raviId, role: 'full' }))
  expect(await asRavi.selectFrom('account').select('id').where('id', '=', demat).execute()).toHaveLength(1)
  expect(await asRavi.selectFrom('indmoney_connection').select('id').execute()).toEqual([])
  expect(await asRavi.selectFrom('cross_check').select('id').execute()).toEqual([])
  expect(await asRavi.selectFrom('review_item').select('kind').where('kind', 'like', 'finance.cross-check%').execute()).toEqual([])
  // Asha sees her own.
  const asAsha = await s.writer(s.asha)
  expect((await asAsha.selectFrom('cross_check').select('id').execute()).length).toBe(2)
})
