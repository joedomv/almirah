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
