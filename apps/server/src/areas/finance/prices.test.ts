import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { newId } from '../../core/db/id.ts'
import { createFakeMarket, startSignedIn } from '../../test-support.ts'

type As = Awaited<ReturnType<typeof startSignedIn>>['signedIn']
const DAY = 24 * 60 * 60_000

interface Holding {
  name: string
  isin: string | null
  units: string
  valueMinor: number | null
  valuedOn: string | null
  tag: 'no-current-price' | 'from-statement' | 'not-valued' | null
}
interface NetWorth {
  currency: string
  totalMinor: number
  stale: number
  unvalued: number
  asVisibleToYou: boolean
  hasAccounts: boolean
  trend: { day: string; valueMinor: number }[]
}

/**
 * A server whose market is faked, on a Thursday at noon in India (2026-12-10), Asha and Ravi signed in. `holds` writes an
 * Account's Holdings as a statement writes them; `tick` lets the jobs run; `later(days)` moves the clock and ticks.
 */
async function start(at = '2026-12-10T06:30:00Z') {
  const market = createFakeMarket()
  const clock = { now: Date.parse(at) }
  const s = await startSignedIn(() => clock.now, undefined, undefined, undefined, undefined, market.get)
  const asRavi = await s.join()
  const finance: Kysely<any> = s.db // Finance's tables are not in the core's type
  const personOf = async (as: As): Promise<string> => ((await (await s.app.request('/api/me', as())).json()) as { member: { personId: string } }).member.personId
  const asha = await personOf(s.signedIn)
  const ravi = await personOf(asRavi)

  /** An Account, with a Balance snapshot when `balanceMinor` is given. */
  const account = async ({ owner = null as string | null, isPrivate = false, kind = 'investment', currency = 'INR', name = 'Made-up demat', balance }: { owner?: string | null; isPrivate?: boolean; kind?: string; currency?: string; name?: string; balance?: [day: string, minor: number] } = {}) => {
    const id = newId()
    await finance.insertInto('account').values({ id, name, kind, institution: null, currency, owner_id: owner, private: isPrivate ? 1 : 0, in_totals: 1, proposed_for: null }).execute()
    if (balance) await snapshot(id, ...balance)
    return id
  }
  const snapshot = (accountId: string, day: string, minor: number) => finance.insertInto('balance_snapshot').values({ id: newId(), account_id: accountId, on_date: day, amount_minor: minor, source: 'member' }).execute()
  /** A set of Holdings on `day`, as a statement writes it: each with its Instrument, its label and the value it states. */
  const holds = async (accountId: string, day: string, holdings: { isin?: string; ticker?: string; exchange?: string; currency?: string; label?: string; units: string; valueMinor?: number | null }[]) => {
    const setId = newId()
    await finance.insertInto('holding_set').values({ id: setId, account_id: accountId, on_date: day, value_minor: 0, content_hash: newId() }).execute()
    for (const { isin, ticker, exchange, currency = 'INR', label, units, valueMinor = null } of holdings) {
      const known = await finance.selectFrom('instrument').select('id').where(isin ? 'isin' : 'ticker', '=', isin ?? ticker!).executeTakeFirst()
      const instrumentId = known?.id ?? newId()
      const name = label ?? `MADE-UP LABEL ${isin ?? ticker}`
      if (!known) await finance.insertInto('instrument').values({ id: instrumentId, isin: isin ?? null, ticker: ticker ?? null, exchange: exchange ?? null, name, asset_class: isin?.startsWith('INF') ? 'mutual_fund' : 'equity', currency }).execute()
      await finance.insertInto('holding').values({ id: newId(), set_id: setId, instrument_id: instrumentId, label: name, units, folio: null, value_minor: valueMinor, invested_minor: null }).execute()
    }
  }
  const tick = async () => {
    for (let i = 0; i < 4; i++) await s.jobs.tick()
  }
  const later = async (days: number) => {
    clock.now += days * DAY
    await tick()
  }
  const holdingsOf = async (as: As, query = ''): Promise<Holding[]> => ((await (await s.app.request(`/api/finance/holdings${query}`, as())).json()) as { groups: { holdings: Holding[] }[] }).groups.flatMap((group) => group.holdings)
  const netWorth = async (as: As, query = ''): Promise<NetWorth> => (await s.app.request(`/api/finance/net-worth${query}`, as())).json()
  return { ...s, market, clock, finance, asRavi, asha, ravi, account, snapshot, holds, tick, later, holdingsOf, netWorth }
}

test('once a day the held Instruments\' prices are fetched from whole public files, and only theirs are kept, each Instrument named as its feed names it (HLD-11, HLD-12)', async () => {
  const s = await start()
  s.market.price('nse', '2026-12-09', 'INE9MU101018', '1234.50', 'MADE-UP INDUSTRIES LIMITED')
  s.market.price('nse', '2026-12-09', 'INE9MU999993', '10.00', 'MADE-UP NOT HELD LIMITED')
  s.market.price('amfi', '2026-12-09', 'INF9MU201CD3', '101.2345', 'Made-up Flexi Cap Fund')
  const demat = await s.account({ owner: s.asha })
  await s.holds(demat, '2026-11-30', [
    { isin: 'INE9MU101018', label: 'MADE-UP IND LTD', units: '10', valueMinor: 12_000_00 },
    { isin: 'INF9MU201CD3', label: 'MADE-UP FLEXI CAP', units: '2.5', valueMinor: 250_00 },
  ])
  await s.tick()

  const prices = await s.finance.selectFrom('price').innerJoin('instrument', 'instrument.id', 'price.instrument_id').select(['instrument.isin', 'price.on_date', 'price.price', 'price.source']).orderBy('instrument.isin').execute()
  expect(prices).toEqual([
    { isin: 'INE9MU101018', on_date: '2026-12-09', price: '1234.50', source: 'nse' },
    { isin: 'INF9MU201CD3', on_date: '2026-12-09', price: '101.2345', source: 'amfi' },
  ])
  // Each Holding at the day's price, named as the feed names it.
  expect(await s.holdingsOf(s.signedIn)).toMatchObject([
    { name: 'MADE-UP INDUSTRIES LIMITED', units: '10', valueMinor: 12_345_00, valuedOn: '2026-12-09', tag: null },
    { name: 'Made-up Flexi Cap Fund - Direct Plan - GROWTH', units: '2.5', valueMinor: 253_09, valuedOn: '2026-12-09', tag: null },
  ])
  // Whole files only: no request names an Instrument.
  expect(s.market.asked.length).toBeGreaterThan(0)
  expect(s.market.asked.filter((request) => /INE9MU|INF9MU/.test(request.url + JSON.stringify(request.headers)))).toEqual([])
})

test('with a feed down on a trading day, its Holdings are tagged "No current price" and keep their last value, which stays in net worth, counted; on a Sunday with Friday\'s prices nothing is tagged (acceptance 5; HLD-13, HLD-29)', async () => {
  const s = await start('2026-12-09T06:30:00Z') // a Wednesday
  s.market.price('nse', '2026-12-08', 'INE9MU101018', '100.00')
  const demat = await s.account({ owner: s.asha })
  await s.holds(demat, '2026-12-01', [{ isin: 'INE9MU101018', units: '10', valueMinor: 900_00 }])
  await s.tick()
  // Tuesday's close is current on Wednesday: Wednesday's file comes out in the evening.
  expect(await s.holdingsOf(s.signedIn)).toMatchObject([{ valueMinor: 1_000_00, valuedOn: '2026-12-08', tag: null }])

  s.market.down('nse')
  await s.later(1) // Thursday: Wednesday's file cannot be had
  expect(await s.holdingsOf(s.signedIn)).toMatchObject([{ valueMinor: 1_000_00, valuedOn: '2026-12-08', tag: 'no-current-price' }])
  expect(await s.netWorth(s.signedIn)).toMatchObject({ currency: 'INR', totalMinor: 1_000_00, stale: 1 })

  s.market.up('nse')
  s.market.price('nse', '2026-12-11', 'INE9MU101018', '110.00')
  await s.later(3) // Sunday, with Friday's close
  expect(await s.holdingsOf(s.signedIn)).toMatchObject([{ valueMinor: 1_100_00, valuedOn: '2026-12-11', tag: null }])
  expect(await s.netWorth(s.signedIn)).toMatchObject({ totalMinor: 1_100_00, stale: 0 })
})

test('a Holding no feed covers shows its statement\'s value, tagged "valued from statement"; one with no value at all is tagged "not valued" and left out of the total (acceptance 12; HLD-30)', async () => {
  const s = await start()
  s.market.price('nse', '2026-12-09', 'INE9MU101018', '100.00')
  const demat = await s.account({ owner: s.asha })
  await s.holds(demat, '2026-11-30', [
    { isin: 'INE9MU101018', units: '1', valueMinor: 90_00 },
    { isin: 'INE9MU201016', label: 'MADE-UP UNLISTED LIMITED', units: '3', valueMinor: 45_00 },
    { isin: 'INE9MU601010', label: 'MADE-UP UNVALUED LIMITED', units: '5', valueMinor: null },
  ])
  await s.tick()
  expect(await s.holdingsOf(s.signedIn)).toMatchObject([
    { name: 'MADE-UP INE9MU101018', valueMinor: 100_00, tag: null },
    { name: 'MADE-UP UNLISTED LIMITED', valueMinor: 45_00, valuedOn: '2026-11-30', tag: 'from-statement' },
    { name: 'MADE-UP UNVALUED LIMITED', valueMinor: null, valuedOn: null, tag: 'not-valued' },
  ])
  // The statement's value counts once: the priced Holding at its price, not beside the statement's Balance snapshot.
  await s.snapshot(demat, '2026-11-30', 999_99)
  expect(await s.netWorth(s.signedIn)).toMatchObject({ totalMinor: 145_00, stale: 0, unvalued: 1 })
})

test('a US Holding is valued in INR at the price and the rate of the day chosen (acceptance 4; HLD-14, HLD-16)', async () => {
  const s = await start()
  await s.secrets.set('tiingo-api-key', 'almirah', 'made-up-key')
  s.market.price('tiingo', '2026-12-07', 'MADE', '190.125')
  s.market.price('tiingo', '2026-12-08', 'MADE', '200.00')
  s.market.rate('2026-12-07', '88.1234')
  s.market.rate('2026-12-08', '88.5000')
  const broker = await s.account({ owner: s.asha, currency: 'USD', name: 'Made-up US broker' })
  await s.holds(broker, '2026-12-01', [{ ticker: 'MADE', exchange: 'NASDAQ', currency: 'USD', units: '10', valueMinor: 1_800_00 }])
  await s.tick()
  // 10 × 190.125 USD × 88.1234 = ₹1,67,544.61425.
  expect(await s.holdingsOf(s.signedIn, '?on=2026-12-07')).toMatchObject([{ valueMinor: 16_754_461, valuedOn: '2026-12-07', tag: null }])
  // 10 × 200 × 88.5 = ₹1,77,000.
  expect(await s.holdingsOf(s.signedIn, '?on=2026-12-08')).toMatchObject([{ valueMinor: 17_700_000, valuedOn: '2026-12-08' }])
  // Tiingo is asked per ticker, with the key in a header (HLD-14); nobody else is told of the ticker.
  const told = s.market.asked.filter((request) => request.url.includes('made'))
  expect(told.length).toBeGreaterThan(0)
  expect(told.every((request) => request.url.startsWith('https://api.tiingo.com/') && request.headers.authorization === 'Token made-up-key' && !request.url.includes('made-up-key'))).toBe(true)
})

test('without a Tiingo key, US Holdings are valued at their last statement\'s value and Tiingo is never asked (HLD-14)', async () => {
  const s = await start()
  s.market.price('tiingo', '2026-12-09', 'MADE', '200.00')
  s.market.rate('2026-12-09', '88.0000')
  const broker = await s.account({ owner: s.asha, currency: 'USD', name: 'Made-up US broker' })
  await s.holds(broker, '2026-12-01', [{ ticker: 'MADE', exchange: 'NASDAQ', currency: 'USD', units: '10', valueMinor: 1_800_00 }])
  await s.tick()
  // USD 1,800.00 at 88: ₹1,58,400.
  expect(await s.holdingsOf(s.signedIn)).toMatchObject([{ valueMinor: 15_840_000, valuedOn: '2026-12-01', tag: 'from-statement' }])
  expect(s.market.asked.filter((request) => request.url.startsWith('https://api.tiingo.com/'))).toEqual([])
})
