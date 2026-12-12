import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { newId } from '../../core/db/id.ts'
import { viewerOf } from '../../core/people/viewer.ts'
import { MARKET_TABLES, marketRun, RUN_MS } from './prices/market.ts'
import type { Tables } from './schema/tables.ts'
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
interface Held {
  groups: { holdings: Holding[] }[]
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
  const personOf = async (as: As) => {
    const me: { member: { personId: string } } = await (await s.app.request('/api/me', as())).json()
    return me.member.personId
  }
  const asha = await personOf(s.signedIn)
  const ravi = await personOf(asRavi)

  /** An Account, with a Balance snapshot when `balanceMinor` is given. */
  const account = async ({ owner = null as string | null, isPrivate = false, kind = 'investment', currency = 'INR', name = 'Made-up demat', balance, inTotals = true }: { owner?: string | null; isPrivate?: boolean; kind?: string; currency?: string; name?: string; balance?: [day: string, minor: number]; inTotals?: boolean } = {}) => {
    const id = newId()
    await finance.insertInto('account').values({ id, name, kind, institution: null, currency, owner_id: owner, private: isPrivate ? 1 : 0, in_totals: inTotals ? 1 : 0, proposed_for: null }).execute()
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
  /** An hour on: the hourly job that stores each day's values runs again. */
  const hour = async () => {
    clock.now += 60 * 60_000
    await tick()
  }
  const holdingsOf = async (as: As, query = '') => {
    const held: Held = await (await s.app.request(`/api/finance/holdings${query}`, as())).json()
    return held.groups.flatMap((group) => group.holdings)
  }
  const netWorth = async (as: As, query = ''): Promise<NetWorth> => (await s.app.request(`/api/finance/net-worth${query}`, as())).json()
  return { ...s, market, clock, finance, asRavi, asha, ravi, account, snapshot, holds, tick, later, hour, holdingsOf, netWorth }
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

/** The stored trend as `{ day: value }`, today's live total left out. */
const byDay = (worth: NetWorth, today: string) => Object.fromEntries(worth.trend.filter((point) => point.day < today).map((point) => [point.day, point.valueMinor]))

test('yesterday\'s stored net worth does not change when today\'s prices arrive; a day stored with a missing price is corrected when that day\'s price arrives (acceptance 6; HLD-22, HLD-32)', async () => {
  const s = await start('2026-12-09T06:30:00Z') // a Wednesday
  s.market.price('nse', '2026-12-07', 'INE9MU101018', '100.00')
  s.market.price('nse', '2026-12-08', 'INE9MU101018', '101.00')
  const demat = await s.account({ owner: s.asha })
  await s.holds(demat, '2026-12-07', [{ isin: 'INE9MU101018', units: '10', valueMinor: 990_00 }])
  await s.tick()
  expect(await s.netWorth(s.signedIn, '?on=2026-12-08')).toMatchObject({ totalMinor: 1_010_00, stale: 0 })

  // Thursday: Wednesday's file cannot be had, so Wednesday is stored at Tuesday's price, tagged.
  s.market.down('nse')
  await s.later(1)
  expect(await s.netWorth(s.signedIn, '?on=2026-12-09')).toMatchObject({ totalMinor: 1_010_00, stale: 1 })
  // Friday: the feed is back; Wednesday's and Thursday's prices arrive. Wednesday is corrected; Tuesday stays.
  s.market.up('nse')
  s.market.price('nse', '2026-12-09', 'INE9MU101018', '102.00')
  s.market.price('nse', '2026-12-10', 'INE9MU101018', '103.00')
  await s.later(1)
  expect(await s.netWorth(s.signedIn, '?on=2026-12-09')).toMatchObject({ totalMinor: 1_020_00, stale: 0 })
  // Saturday: Friday's price arrives; Thursday's stored value does not change.
  s.market.price('nse', '2026-12-11', 'INE9MU101018', '150.00')
  await s.later(1)
  const worth = await s.netWorth(s.signedIn)
  expect(byDay(worth, '2026-12-12')).toEqual({ '2026-12-07': 1_000_00, '2026-12-08': 1_010_00, '2026-12-09': 1_020_00, '2026-12-10': 1_030_00, '2026-12-11': 1_500_00 })
  expect(worth).toMatchObject({ totalMinor: 1_500_00, stale: 0 })
})

test('a Holding added with a date six months back raises net worth on every day since, each at its own day\'s price, and leaves earlier days as they were (acceptance 13; HLD-32, HLD-33)', async () => {
  const s = await start()
  const savings = await s.account({ owner: s.asha, kind: 'savings', name: 'Made-up savings', balance: ['2026-05-01', 1_000_00] })
  // A price for every weekday from June on: 100 plus the day of the month.
  for (let day = '2026-06-01'; day <= '2026-12-11'; day = new Date(Date.parse(day) + DAY).toISOString().slice(0, 10)) {
    if (![0, 6].includes(new Date(day).getUTCDay())) s.market.price('nse', day, 'INE9MU101018', `${100 + Number(day.slice(8))}.00`)
  }
  await s.tick()
  const before = byDay(await s.netWorth(s.signedIn), '2026-12-10')
  expect(Object.values(before).every((value) => value === 1_000_00)).toBe(true)

  const demat = await s.account({ owner: s.asha })
  await s.holds(demat, '2026-06-10', [{ isin: 'INE9MU101018', units: '1', valueMinor: 109_00 }])
  // The next day's fetch finds the new Instrument in its feed and fetches its history, a bounded stretch a run.
  await s.later(1)
  for (let run = 0; run < 3; run++) await s.hour()
  const after = byDay(await s.netWorth(s.signedIn), '2026-12-11')
  // Earlier days are as they were.
  expect(Object.entries(after).filter(([day]) => day < '2026-06-10')).toEqual(Object.entries(before).filter(([day]) => day < '2026-06-10'))
  // Each day since at its own price; a weekend at Friday's.
  expect(after['2026-06-10']).toBe(1_000_00 + 110_00)
  expect(after['2026-09-15']).toBe(1_000_00 + 115_00)
  expect(after['2026-09-19']).toBe(1_000_00 + 118_00)
  expect(after['2026-12-09']).toBe(1_000_00 + 109_00)
  expect(after['2026-12-10']).toBe(1_000_00 + 110_00)
  expect(Object.keys(after).filter((day) => day >= '2026-06-10')).toHaveLength(184)
  // Only whole days' files were asked for the history, never the Instrument.
  expect(s.market.asked.filter((request) => request.url.includes('INE9MU'))).toEqual([])
})

test('a statement that arrives late changes the stored values from its date on only (acceptance 14; HLD-32)', async () => {
  const s = await start()
  for (const day of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09']) s.market.price('nse', day, 'INE9MU101018', '100.00')
  const demat = await s.account({ owner: s.asha })
  await s.holds(demat, '2026-12-01', [{ isin: 'INE9MU101018', units: '10', valueMinor: 1_000_00 }])
  await s.tick()
  const before = byDay(await s.netWorth(s.signedIn), '2026-12-10')
  // The statement for 4 December comes now: twenty units since then.
  await s.holds(demat, '2026-12-04', [{ isin: 'INE9MU101018', units: '20', valueMinor: 2_000_00 }])
  await s.hour()
  const after = byDay(await s.netWorth(s.signedIn), '2026-12-10')
  expect(Object.fromEntries(Object.entries(after).filter(([day]) => day < '2026-12-04'))).toEqual(Object.fromEntries(Object.entries(before).filter(([day]) => day < '2026-12-04')))
  expect(Object.entries(after).filter(([day]) => day >= '2026-12-04').every(([, value]) => value === 2_000_00)).toBe(true)
  expect(before['2026-12-05']).toBe(1_000_00)
})

test('Member B\'s net worth and its stored trend leave out Member A\'s Private Account and say "As visible to you", never what is hidden; A\'s is not labelled (acceptance 7; HLD-19, HLD-21, HLD-34)', async () => {
  const s = await start()
  await s.account({ owner: s.asha, kind: 'savings', name: 'Made-up shared', balance: ['2026-12-01', 1_000_00] })
  await s.account({ owner: s.asha, kind: 'savings', name: 'Made-up private', isPrivate: true, balance: ['2026-12-01', 7_777_00] })
  await s.tick()
  const asha = await s.netWorth(s.signedIn)
  const ravi = await s.netWorth(s.asRavi)
  expect(asha).toMatchObject({ totalMinor: 8_777_00, asVisibleToYou: false })
  expect(ravi).toMatchObject({ totalMinor: 1_000_00, asVisibleToYou: true })
  expect(byDay(asha, '2026-12-10')['2026-12-05']).toBe(8_777_00)
  expect(byDay(ravi, '2026-12-10')['2026-12-05']).toBe(1_000_00)
  expect(await s.netWorth(s.asRavi, '?on=2026-12-05')).toMatchObject({ totalMinor: 1_000_00, asVisibleToYou: true })
  expect(JSON.stringify(ravi)).not.toMatch(/7,?777|private/i)
})

test('an Account the Almirah owns is counted once in the Almirah\'s scope and not at all in a Person\'s, today and in the trend (acceptance 8; HLD-19, HLD-20)', async () => {
  const s = await start()
  await s.account({ owner: null, kind: 'savings', name: 'Made-up household', balance: ['2026-12-01', 5_000_00] })
  await s.account({ owner: s.asha, kind: 'savings', name: 'Made-up Asha', balance: ['2026-12-01', 1_000_00] })
  await s.account({ owner: s.ravi, kind: 'credit_card', name: 'Made-up card', balance: ['2026-12-01', 300_00] })
  await s.tick()
  const almirah = await s.netWorth(s.signedIn)
  expect(almirah.totalMinor).toBe(5_700_00)
  expect(byDay(almirah, '2026-12-10')['2026-12-02']).toBe(5_700_00)
  const asha = await s.netWorth(s.signedIn, `?persons=${s.asha}`)
  expect(asha.totalMinor).toBe(1_000_00)
  expect(byDay(asha, '2026-12-10')['2026-12-02']).toBe(1_000_00)
  expect((await s.netWorth(s.signedIn, `?persons=${s.asha},${s.ravi}`)).totalMinor).toBe(700_00)
})

test('a feed that has failed for three days is shown to every Full Member, and to no Limited Member; it clears once the feed answers (HLD-31)', async () => {
  const s = await start()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  s.market.price('nse', '2026-12-09', 'INE9MU101018', '100.00')
  await s.holds(await s.account({ owner: s.asha }), '2026-12-01', [{ isin: 'INE9MU101018', units: '1' }])
  await s.tick()
  const feeds = async (as: As) => {
    const answer: { failing: { feed: string; words: string; since: string }[] } = await (await s.app.request('/api/finance/prices/feeds', as())).json()
    return answer
  }
  expect(await feeds(s.signedIn)).toEqual({ failing: [] })

  s.market.down('nse')
  await s.later(1)
  await s.later(1)
  expect(await feeds(s.signedIn)).toEqual({ failing: [] })
  await s.later(1)
  const failing = { failing: [{ feed: 'nse', words: 'NSE\'s daily prices', since: '2026-12-11', days: 3 }] }
  expect(await feeds(s.signedIn)).toEqual(failing)
  expect(await feeds(s.asRavi)).toEqual(failing)
  expect((await s.app.request('/api/finance/prices/feeds', asKavi())).status).toBe(403)

  s.market.up('nse')
  await s.later(1)
  expect(await feeds(s.signedIn)).toEqual({ failing: [] })
})

test('Status shows the day of the newest price of what the Member sees held; a Private Holding gives no one else a date (OPS-35, ADR 0004)', async () => {
  const s = await start()
  const status = async (as: As) => {
    const answer: { latestPrices: string | null } = await (await s.app.request('/api/status', as())).json()
    return answer.latestPrices
  }
  expect(await status(s.signedIn)).toBeNull()
  s.market.price('nse', '2026-12-09', 'INE9MU101018', '100.00')
  await s.holds(await s.account({ owner: s.asha, isPrivate: true }), '2026-12-01', [{ isin: 'INE9MU101018', units: '1' }])
  await s.tick()
  expect(await status(s.signedIn)).toBe('2026-12-09')
  expect(await status(s.asRavi)).toBeNull()
})

test('with outside requests turned off (MARKET_DATA=off), no feed is ever asked and Holdings are valued from their statements (HLD-11)', async () => {
  const s = await startSignedIn()
  const finance: Kysely<any> = s.db
  const account = newId()
  await finance.insertInto('account').values({ id: account, name: 'Made-up demat', kind: 'investment', institution: null, currency: 'INR', owner_id: null, private: 0, in_totals: 1, proposed_for: null }).execute()
  const set = newId()
  await finance.insertInto('holding_set').values({ id: set, account_id: account, on_date: '2026-01-01', value_minor: 0, content_hash: 'made-up' }).execute()
  const instrument = newId()
  await finance.insertInto('instrument').values({ id: instrument, isin: 'INE9MU101018', name: 'MADE-UP', asset_class: 'equity', currency: 'INR' }).execute()
  await finance.insertInto('holding').values({ id: newId(), set_id: set, instrument_id: instrument, label: 'MADE-UP', units: '1', value_minor: 5_00 }).execute()
  for (let i = 0; i < 3; i++) await s.jobs.tick()
  expect(await finance.selectFrom('price_feed').selectAll().execute()).toEqual([])
  const held: Held = await (await s.app.request('/api/finance/holdings', s.signedIn())).json()
  expect(held.groups[0]!.holdings[0]).toMatchObject({ valueMinor: 5_00, tag: 'from-statement' })
})

test('spending in a foreign currency is counted in the Home currency at its own day\'s rate, the last one published on a weekend (TXN-30)', async () => {
  const s = await start()
  s.market.rate('2026-12-04', '88.0000')
  await s.tick()
  const card = await s.account({ owner: s.asha, kind: 'credit_card', currency: 'USD', name: 'Made-up USD card' })
  await s.finance.insertInto('transaction').values({ id: newId(), account_id: card, on_date: '2026-12-05', amount_minor: 10_00, currency: 'USD', direction: 'debit', description: 'MADE-UP SHOP', status: 'confirmed' }).execute()
  const spending: { totalMinor: number; unconverted: unknown[] } = await (await s.app.request('/api/finance/spending?month=2026-12', s.signedIn())).json()
  expect(spending).toMatchObject({ totalMinor: 880_00, unconverted: [] })
})

test('when RBI does not answer, the rate is FBIL\'s; when FBIL does not either, the ECB\'s (HLD-15)', async () => {
  const s = await start()
  await s.account({ owner: s.asha, kind: 'savings', currency: 'USD', name: 'Made-up USD savings', balance: ['2026-12-01', 100_00] })
  s.market.rate('2026-12-08', '88.0000', 'rbi')
  s.market.rate('2026-12-08', '87.0000', 'fbil')
  s.market.rate('2026-12-08', '86.0000', 'ecb')
  s.market.down('rbi')
  await s.tick()
  expect((await s.netWorth(s.signedIn)).totalMinor).toBe(8_700_00)
  const sources = async () => (await s.finance.selectFrom('fx_rate').select(['on_date', 'source']).orderBy('on_date').execute()).map((rate) => `${rate.on_date} ${rate.source}`)
  expect(await sources()).toEqual(['2026-12-08 fbil'])

  s.market.down('fbil')
  s.market.rate('2026-12-10', '85.5000', 'ecb')
  await s.later(1)
  expect(await sources()).toEqual(['2026-12-08 fbil', '2026-12-10 ecb'])
  expect((await s.netWorth(s.signedIn)).totalMinor).toBe(8_550_00)
})

test('an Overdraft loan counts what is owed as debt: its Balance snapshot, plus what was drawn less what was paid in since; a snapshot added for a past day changes the stored days from it on (HLD-18, HLD-32)', async () => {
  const s = await start()
  const loan = await s.account({ owner: s.asha, kind: 'overdraft_loan', name: 'Made-up overdraft loan', balance: ['2026-12-01', 50_000_00] })
  const moved = (day: string, direction: 'debit' | 'credit', minor: number) =>
    s.finance.insertInto('transaction').values({ id: newId(), account_id: loan, on_date: day, amount_minor: minor, currency: 'INR', direction, description: 'MADE-UP', status: 'confirmed' }).execute()
  await moved('2026-12-03', 'debit', 5_000_00)
  await moved('2026-12-05', 'credit', 20_000_00)
  await s.tick()
  expect((await s.netWorth(s.signedIn)).totalMinor).toBe(-35_000_00)
  expect(byDay(await s.netWorth(s.signedIn), '2026-12-10')).toMatchObject({ '2026-12-02': -50_000_00, '2026-12-03': -55_000_00, '2026-12-05': -35_000_00, '2026-12-09': -35_000_00 })

  // The lender's statement for 4 December says 60,000 was owed that day.
  await s.snapshot(loan, '2026-12-04', 60_000_00)
  await s.hour()
  expect(byDay(await s.netWorth(s.signedIn), '2026-12-10')).toMatchObject({ '2026-12-03': -55_000_00, '2026-12-04': -60_000_00, '2026-12-05': -40_000_00, '2026-12-09': -40_000_00 })
})

test('net worth is not given for a day to come, nor for a day that is not one', async () => {
  const s = await start()
  for (const query of ['?on=2026-12-11', '?on=2026-02-30', '?from=made-up']) expect((await s.app.request(`/api/finance/net-worth${query}`, s.signedIn())).status).toBe(400)
  expect((await s.app.request('/api/finance/net-worth?on=2026-12-10', s.signedIn())).status).toBe(200)
})

/** #49's routes: an Account added by a Member, and the values they give it on a day. */
const asMember = (s: Awaited<ReturnType<typeof start>>) => {
  const send = (method: string, path: string, body?: unknown) => s.app.request(path, s.signedIn({ method, headers: { 'content-type': 'application/json' }, ...(body !== undefined && { body: JSON.stringify(body) }) }))
  return {
    add: async (body: object) => {
      const added: { id: string } = await (await send('POST', '/api/finance/accounts', { ownerId: s.asha, ...body })).json()
      return added.id
    },
    value: async (accountId: string, body: object) => {
      const res = await send('POST', `/api/finance/accounts/${accountId}/snapshots`, body)
      expect(res.status).toBe(201)
      const made: { id: string } = await res.json()
      return made.id
    },
    change: async (accountId: string, snapshotId: string, body: object) => expect((await send('PATCH', `/api/finance/accounts/${accountId}/snapshots/${snapshotId}`, body)).status).toBe(200),
    remove: async (accountId: string, snapshotId: string) => expect((await send('DELETE', `/api/finance/accounts/${accountId}/snapshots/${snapshotId}`)).status).toBe(204),
    owed: async (accountId: string) => {
      const { accounts }: { accounts: { id: string; overdraft?: { owedMinor: number; availableMinor: number } }[] } = await (await send('GET', '/api/finance/accounts')).json()
      return accounts.find((account) => account.id === accountId)!.overdraft!
    },
  }
}

test('an Overdraft loan counts what is owed as debt, today and in each stored day, and never what is available to withdraw (HLD-18, HLD-19, TXN-33, #49)', async () => {
  const s = await start()
  const member = asMember(s)
  const loan = await member.add({ name: 'Made-up Money Saver', kind: 'overdraft_loan', currency: 'INR' })
  await member.value(loan, { onDate: '2026-12-01', amountMinor: 12_345_67, limitMinor: 50_000_00 })
  await s.finance.insertInto('transaction').values({ id: newId(), account_id: loan, on_date: '2026-12-04', amount_minor: 1_000_00, currency: 'INR', direction: 'debit', description: 'MADE-UP DRAWN', status: 'confirmed' }).execute()
  await s.hour()
  const owed = await member.owed(loan)
  expect(owed).toMatchObject({ owedMinor: 13_345_67, availableMinor: 36_654_33 })
  const worth = await s.netWorth(s.signedIn)
  expect(worth.totalMinor).toBe(-owed.owedMinor)
  expect(byDay(worth, '2026-12-10')).toMatchObject({ '2026-12-01': -12_345_67, '2026-12-03': -12_345_67, '2026-12-04': -13_345_67, '2026-12-09': -13_345_67 })
})

test('a value a Member gave, corrected, moved to another day and deleted, changes the stored trend from the earliest day it touched, and no day before (HLD-32, TXN-39, #49)', async () => {
  const s = await start()
  const member = asMember(s)
  const gold = await member.add({ name: 'Made-up gold', kind: 'other_asset', currency: 'INR' })
  await member.value(gold, { onDate: '2026-11-01', amountMinor: 1_000_00 })
  const later = await member.value(gold, { onDate: '2026-12-05', amountMinor: 2_000_00 })
  await s.hour()
  const trend = async () => byDay(await s.netWorth(s.signedIn), '2026-12-10')
  expect(await trend()).toMatchObject({ '2026-12-02': 1_000_00, '2026-12-05': 2_000_00, '2026-12-09': 2_000_00 })

  await member.change(gold, later, { amountMinor: 2_500_00 })
  await s.hour()
  expect(await trend()).toMatchObject({ '2026-12-04': 1_000_00, '2026-12-05': 2_500_00, '2026-12-09': 2_500_00 })
  await member.change(gold, later, { onDate: '2026-12-02' })
  await s.hour()
  expect(await trend()).toMatchObject({ '2026-12-01': 1_000_00, '2026-12-02': 2_500_00, '2026-12-04': 2_500_00, '2026-12-09': 2_500_00 })
  await member.remove(gold, later)
  await s.hour()
  const after = await trend()
  expect(Object.entries(after).filter(([day]) => day >= '2026-11-01').every(([, value]) => value === 1_000_00)).toBe(true)
  expect(after['2026-10-31']).toBeUndefined()
})

test('an other asset in another currency is counted in the Home currency at each day\'s own rate (HLD-16, HLD-18, TXN-39, #49)', async () => {
  const s = await start()
  const member = asMember(s)
  const coins = await member.add({ name: 'Made-up dollar coins', kind: 'other_asset', currency: 'USD' })
  await member.value(coins, { onDate: '2026-12-01', amountMinor: 100_00 })
  s.market.rate('2026-12-01', '88.0000')
  s.market.rate('2026-12-04', '89.5000')
  s.market.rate('2026-12-09', '90.2500')
  await s.tick()
  await s.hour()
  // A weekend, or a day with no rate, takes the last rate before it.
  expect(byDay(await s.netWorth(s.signedIn), '2026-12-10')).toMatchObject({ '2026-12-01': 8_800_00, '2026-12-03': 8_800_00, '2026-12-04': 8_950_00, '2026-12-06': 8_950_00, '2026-12-09': 9_025_00 })
  expect((await s.netWorth(s.signedIn)).totalMinor).toBe(9_025_00)
})

test('with BSE failing, as it does from Node today, an Instrument only BSE lists is valued from its statement, tagged; NSE still prices the rest (HLD-30, HLD-31)', async () => {
  const s = await start()
  s.market.price('nse', '2026-12-09', 'INE9MU101018', '100.00')
  s.market.price('bse', '2026-12-09', 'INE9MU601010', '10.25')
  s.market.down('bse')
  await s.holds(await s.account({ owner: s.asha }), '2026-11-30', [
    { isin: 'INE9MU101018', units: '1', valueMinor: 90_00 },
    { isin: 'INE9MU601010', label: 'MADE-UP BSE ONLY LIMITED', units: '4', valueMinor: 40_00 },
  ])
  await s.tick()
  expect(await s.holdingsOf(s.signedIn)).toMatchObject([
    { name: 'MADE-UP BSE ONLY LIMITED', valueMinor: 40_00, valuedOn: '2026-11-30', tag: 'from-statement' },
    { name: 'MADE-UP INE9MU101018', valueMinor: 100_00, tag: null },
  ])
})

test('"As visible to you" is said only when an Account that would be in this very total is hidden: not for another Person\'s scope, nor for one left out of totals; a Limited Member always gets it (HLD-21, review finding 4)', async () => {
  const s = await start()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  await s.account({ owner: s.ravi, kind: 'savings', name: 'Made-up Ravi', balance: ['2026-12-01', 1_000_00] })
  // Asha's Private other asset, left out of household totals.
  await s.account({ owner: s.asha, kind: 'other_asset', name: 'Made-up gold', isPrivate: true, inTotals: false, balance: ['2026-12-01', 5_000_00] })
  expect((await s.netWorth(s.asRavi)).asVisibleToYou).toBe(false)
  // Now one in totals: it is in the Almirah's total, and in Asha's, never in Ravi's own.
  await s.account({ owner: s.asha, kind: 'savings', name: 'Made-up private savings', isPrivate: true, balance: ['2026-12-01', 7_000_00] })
  expect((await s.netWorth(s.asRavi)).asVisibleToYou).toBe(true)
  expect((await s.netWorth(s.asRavi, `?persons=${s.ravi}`)).asVisibleToYou).toBe(false)
  expect((await s.netWorth(s.asRavi, `?persons=${s.asha}`)).asVisibleToYou).toBe(true)
  expect((await s.netWorth(s.signedIn)).asVisibleToYou).toBe(false)
  expect((await s.netWorth(asKavi)).asVisibleToYou).toBe(true)
})

test('deleting an Account\'s only value takes it out of every stored day, not just today\'s total (HLD-32, review finding 7)', async () => {
  const s = await start()
  const member = asMember(s)
  const gold = await member.add({ name: 'Made-up gold', kind: 'other_asset', currency: 'INR' })
  const only = await member.value(gold, { onDate: '2026-12-01', amountMinor: 1_000_00 })
  await s.hour()
  expect(byDay(await s.netWorth(s.signedIn), '2026-12-10')['2026-12-05']).toBe(1_000_00)
  await member.remove(gold, only)
  await s.hour()
  expect(byDay(await s.netWorth(s.signedIn), '2026-12-10')).toEqual({})
  expect(await s.netWorth(s.signedIn, '?on=2026-12-05')).toMatchObject({ totalMinor: 0 })
})

test('with USD as the Home currency, a late USD rate re-values an INR Account\'s past days too (HLD-32, review finding 9)', async () => {
  const s = await start()
  await s.finance.updateTable('almirah').set({ home_currency: 'USD' }).execute()
  await s.account({ owner: s.asha, kind: 'savings', name: 'Made-up rupees', balance: ['2026-12-01', 88_000_00] })
  s.market.rate('2026-12-01', '88.0000')
  await s.tick()
  expect(byDay(await s.netWorth(s.signedIn), '2026-12-10')['2026-12-05']).toBe(1_000_00)
  // A rate for 4 December arrives late: from that day on, a rupee is worth less.
  s.market.rate('2026-12-04', '110.0000')
  await s.later(1)
  const after = byDay(await s.netWorth(s.signedIn), '2026-12-11')
  expect([after['2026-12-03'], after['2026-12-04'], after['2026-12-09']]).toEqual([1_000_00, 800_00, 800_00])
})

test('A Private Account\'s job-created daily value is visible only to its Owner and Guardians (HLD-22, review finding 15)', async () => {
  const s = await start()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  const me: { member: { personId: string } } = await (await s.app.request('/api/me', asKavi())).json()
  const kavi = me.member.personId
  // Asha is Kavi's Guardian.
  await s.finance.insertInto('guardian').values({ id: newId(), person_id: kavi, guardian_id: s.asha }).execute()
  const pocket = await s.account({ owner: kavi, kind: 'cash', name: 'Made-up pocket money', isPrivate: true, balance: ['2026-12-01', 500_00] })
  await s.tick()
  // The job stored its days: read straight from the table, as no route does.
  expect((await s.finance.selectFrom('account_value').select('id').where('account_id', '=', pocket).execute()).length).toBeGreaterThan(5)
  const storedFor = async (personId: string, role: 'full' | 'limited') =>
    (await s.visibility.scoped<{ account_value: { id: string; account_id: string } }>(await viewerOf(s.db, { personId, role })).selectFrom('account_value').select('id').where('account_id', '=', pocket).execute()).length
  expect(await storedFor(kavi, 'limited')).toBeGreaterThan(5)
  expect(await storedFor(s.asha, 'full')).toBeGreaterThan(5)
  expect(await storedFor(s.ravi, 'full')).toBe(0)
})

test('values are worked out exactly and rounded once: a USD Home currency converts INR by the rate itself, not a rounded inverse; a Holding whose value no exact number holds is tagged and left out (HLD-16, review finding 12)', async () => {
  const s = await start()
  await s.finance.updateTable('almirah').set({ home_currency: 'USD' }).execute()
  // ₹1,00,00,000.50 at 3 INR to the dollar is exactly $3,333,333.50. Through the inverse rounded to eight places first,
  // 0.33333333, it would be $3,333,333.47.
  await s.account({ owner: s.asha, kind: 'savings', name: 'Made-up rupees', balance: ['2026-12-01', 1_00_00_000_50] })
  s.market.rate('2026-12-01', '3')
  await s.tick()
  expect((await s.netWorth(s.signedIn)).totalMinor).toBe(333_333_350)

  await s.finance.updateTable('almirah').set({ home_currency: 'INR' }).execute()
  s.market.price('nse', '2026-12-11', 'INE9MU101018', '9'.repeat(9) + '.99')
  const demat = await s.account({ owner: s.asha })
  await s.holds(demat, '2026-12-01', [{ isin: 'INE9MU101018', label: 'MADE-UP HUGE LIMITED', units: '99999999.999', valueMinor: 1_00 }])
  await s.later(1)
  expect(await s.holdingsOf(s.signedIn)).toMatchObject([{ name: 'MADE-UP INE9MU101018', valueMinor: null, tag: 'too-large' }])
  expect(await s.netWorth(s.signedIn)).toMatchObject({ unvalued: 1 })
})

const hostsAsked = (s: Awaited<ReturnType<typeof start>>) => [...new Set(s.market.asked.map((request) => new URL(request.url).host))].sort()

test('with nothing held, every public file is still fetched once a day, so no request says whether anything is held (review finding 3)', async () => {
  const s = await start()
  await s.tick()
  // With no rate kept yet, the RBI gap is asked of FBIL and the ECB too: the same whatever is held.
  expect(hostsAsked(s)).toEqual(['npstrust.org.in', 'nsearchives.nseindia.com', 'portal.amfiindia.com', 'www.bseindia.com', 'www.ecb.europa.eu', 'www.fbil.org.in', 'www.rbi.org.in'])
  // Once a day: running again the same day asks nothing more.
  const before = s.market.asked.length
  await s.hour()
  expect(s.market.asked.length).toBe(before)
})

test('price history is asked in fixed calendar ranges that do not depend on when anything was first held; Tiingo from 1 January of the year a ticker was first held (review finding 5)', async () => {
  const askedFor = async (heldFrom: string) => {
    const s = await start()
    await s.secrets.set('tiingo-api-key', 'almirah', 'made-up-key')
    await s.holds(await s.account({ owner: s.asha }), heldFrom, [{ isin: 'INE9MU101018', units: '1' }, { ticker: 'MADE', exchange: 'NASDAQ', currency: 'USD', units: '1' }])
    s.market.price('nse', '2026-12-09', 'INE9MU101018', '100.00')
    s.market.price('tiingo', '2026-12-09', 'MADE', '10.00')
    for (let run = 0; run < 3; run++) await s.later(1)
    return s.market.asked.filter((request) => !request.url.includes('api.tiingo.com')).map((request) => `${request.method} ${request.url} ${request.method === 'POST' ? '' : ''}`)
  }
  const early = await askedFor('2026-03-03')
  const late = await askedFor('2026-11-30')
  expect(early).toEqual(late)
  // The rates and the exchanges' history go back to 1 January of last year, whatever is held.
  expect(early.some((request) => request.includes('BhavCopy_NSE_CM_0_0_0_20250101_'))).toBe(true)
  expect(early.some((request) => request.includes('BhavCopy_NSE_CM_0_0_0_20241231_'))).toBe(false)
  const tiingo = async (heldFrom: string) => {
    const s = await start()
    await s.secrets.set('tiingo-api-key', 'almirah', 'made-up-key')
    await s.holds(await s.account({ owner: s.asha }), heldFrom, [{ ticker: 'MADE', exchange: 'NASDAQ', currency: 'USD', units: '1' }])
    await s.tick()
    return s.market.asked.filter((request) => request.url.includes('api.tiingo.com')).map((request) => new URL(request.url).searchParams.get('startDate'))
  }
  expect(await tiingo('2026-03-03')).toEqual(['2026-01-01'])
})

test('the RBI form is posted for a fixed range, from 1 January of last year, whatever is held (review finding 5)', async () => {
  const s = await start()
  await s.holds(await s.account({ owner: s.asha, currency: 'USD' }), '2026-11-03', [{ ticker: 'MADE', exchange: 'NASDAQ', currency: 'USD', units: '1' }])
  const bodies: string[] = []
  s.market.hooks.during = () => undefined
  await s.tick()
  for (const request of s.market.asked.filter((asked) => asked.method === 'POST')) bodies.push(request.url)
  expect(bodies).toEqual(['https://www.rbi.org.in/scripts/ReferenceRateArchive.aspx'])
  const sent = s.market.sent.filter((body) => body.includes('txtFromDate'))
  expect(sent.map((body) => new URLSearchParams(body).get('txtFromDate'))).toEqual(['01/01/2025'])
})

test('an Instrument held after another\'s history was fetched still gets its own past prices (review finding 6, HLD-33)', async () => {
  const s = await start()
  for (const day of ['2026-11-02', '2026-11-03', '2026-11-04']) {
    s.market.price('nse', day, 'INE9MU101018', '100.00')
    s.market.price('nse', day, 'INE9MU201016', '20.00')
  }
  s.market.price('nse', '2026-12-09', 'INE9MU101018', '101.00')
  s.market.price('nse', '2026-12-09', 'INE9MU201016', '21.00')
  // The next trading day's file lists both, as the exchange's does.
  s.market.price('nse', '2026-12-11', 'INE9MU101018', '101.00')
  s.market.price('nse', '2026-12-11', 'INE9MU201016', '21.00')
  const demat = await s.account({ owner: s.asha })
  await s.holds(demat, '2026-11-02', [{ isin: 'INE9MU101018', units: '1' }])
  await s.tick()
  // A later statement brings a second Instrument, held since the same day.
  await s.holds(demat, '2026-11-02', [{ isin: 'INE9MU101018', units: '1' }, { isin: 'INE9MU201016', units: '2' }])
  await s.later(1)
  await s.hour()
  expect(await s.holdingsOf(s.signedIn, '?on=2026-11-03')).toMatchObject([
    { name: 'MADE-UP INE9MU101018', valueMinor: 100_00, valuedOn: '2026-11-03' },
    { name: 'MADE-UP INE9MU201016', valueMinor: 40_00, valuedOn: '2026-11-03' },
  ])
})

test('a USD rate RBI leaves out after its newest is asked of FBIL, then of the ECB\'s whole archive; one nobody has is asked again the next day (review finding 8, HLD-15)', async () => {
  const s = await start()
  s.market.rate('2026-12-07', '88.0000', 'rbi')
  s.market.rate('2026-12-08', '88.1000', 'fbil')
  s.market.rate('2026-12-09', '88.2000', 'ecb')
  s.market.rate('2025-06-02', '80.0000', 'ecb')
  await s.tick()
  const kept = async () => (await s.finance.selectFrom('fx_rate').select(['on_date', 'source']).orderBy('on_date').execute()).map((rate) => `${rate.on_date} ${rate.source}`)
  expect(await kept()).toEqual(['2025-06-02 ecb', '2026-12-07 rbi', '2026-12-08 fbil', '2026-12-09 ecb'])
  // Thursday's rate comes from nobody today; RBI has it tomorrow.
  s.market.rate('2026-12-10', '88.3000', 'rbi')
  await s.later(1)
  expect(await kept()).toContain('2026-12-10 rbi')
})

test('a file whose rows are dated another day than the one asked writes no price and opens no day (review finding 11)', async () => {
  const s = await start()
  await s.holds(await s.account({ owner: s.asha }), '2026-12-01', [{ isin: 'INE9MU101018', units: '1', valueMinor: 90_00 }])
  s.market.price('nse', '2026-12-09', 'INE9MU101018', '100.00')
  s.market.misdate('nse', '2026-12-09', '2026-12-11')
  await s.tick()
  expect(await s.finance.selectFrom('price').selectAll().execute()).toEqual([])
  expect(await s.finance.selectFrom('price_day').select('on_date').where('on_date', '=', '2026-12-11').execute()).toEqual([])
})

test('a run stops within its time limit, below the job runner\'s lease, and the next carries on from where it stopped (review finding 13)', async () => {
  const s = await start()
  await s.holds(await s.account({ owner: s.asha }), '2026-12-01', [{ isin: 'INE9MU101018', units: '1' }])
  s.market.price('nse', '2026-12-09', 'INE9MU101018', '100.00')
  // Every request takes a minute.
  s.market.hooks.during = () => {
    s.clock.now += 60_000
  }
  // One run of the job, as the core runs it: only the tables it names, the faked internet, no Tiingo key.
  const run = () => marketRun(() => '2026-12-10', () => s.clock.now)({ tables: s.visibility.limitedTo<Tables>(MARKET_TABLES), get: s.market.get, operatorKey: async () => undefined })
  const started = s.clock.now
  expect(await run()).toBe('more')
  expect(s.clock.now - started).toBeLessThanOrEqual(RUN_MS + 60_000)
  expect(s.clock.now - started).toBeLessThan(10 * 60_000)
  let runs = 1
  while ((await run()) === 'more' && runs < 400) runs++
  expect(runs).toBeGreaterThan(50)
  // Run after run, it reached 1 January of last year.
  expect(s.market.asked.some((request) => request.url.includes('BhavCopy_NSE_CM_0_0_0_20250101_'))).toBe(true)
})

test('a failing feed is tried once a day, its failed days counted as days, and one standing notice shown from the third (review finding 14, HLD-31)', async () => {
  const s = await start()
  s.market.down('bse')
  const bseAsked = () => s.market.asked.filter((request) => request.url.includes('bseindia')).length
  const feeds = async () => {
    const answer: { failing: { feed: string }[] } = await (await s.app.request('/api/finance/prices/feeds', s.signedIn())).json()
    return answer.failing
  }
  await s.tick()
  await s.hour()
  await s.hour()
  expect(bseAsked()).toBe(1)
  // The server is off for three days: one failed day, not four.
  await s.later(3)
  expect(await feeds()).toEqual([])
  expect(bseAsked()).toBe(2)
  await s.later(1)
  expect(await feeds()).toEqual([{ feed: 'bse', words: 'BSE\'s daily prices', since: '2026-12-10', days: 3 }])
})

test('a Tiingo failure is shown only to Members who see a Holding it prices (review finding 3)', async () => {
  const s = await start()
  await s.secrets.set('tiingo-api-key', 'almirah', 'made-up-key')
  await s.holds(await s.account({ owner: s.asha, isPrivate: true, currency: 'USD' }), '2026-12-01', [{ ticker: 'MADE', exchange: 'NASDAQ', currency: 'USD', units: '1' }])
  s.market.down('tiingo')
  for (let day = 0; day < 3; day++) await s.later(1)
  const feeds = async (as: As) => {
    const answer: { failing: { feed: string }[] } = await (await s.app.request('/api/finance/prices/feeds', as())).json()
    return answer.failing.map((feed) => feed.feed)
  }
  expect(await feeds(s.signedIn)).toEqual(['tiingo'])
  expect(await feeds(s.asRavi)).toEqual([])
})

test('AMFI\'s web page for today, whose report is not out yet, is no failure; for a past day it is one (seen 2026-12-11; review finding 10)', async () => {
  const s = await start()
  await s.holds(await s.account({ owner: s.asha }), '2026-12-01', [{ isin: 'INF9MU201CD3', units: '1' }])
  s.market.price('amfi', '2026-12-09', 'INF9MU201CD3', '100.00')
  s.market.notYet('amfi', '2026-12-10')
  await s.tick()
  const amfiState = async () => s.finance.selectFrom('price_feed').select(['failed_days', 'newest_day']).where('feed', '=', 'amfi').executeTakeFirstOrThrow()
  expect(await amfiState()).toEqual({ failed_days: 0, newest_day: '2026-12-09' })
  expect(await s.holdingsOf(s.signedIn)).toMatchObject([{ valueMinor: 100_00, valuedOn: '2026-12-09' }])
  // The next day, 10 December's report is still that page: now it is a failure.
  await s.later(1)
  expect(await amfiState()).toMatchObject({ failed_days: 1 })
})

test('a ticker is no longer sent to Tiingo once no Holding of it remains (final review, privacy 10)', async () => {
  const s = await start()
  await s.secrets.set('tiingo-api-key', 'almirah', 'made-up-key')
  await s.holds(await s.account({ owner: s.asha }), '2026-11-03', [{ ticker: 'MADE', exchange: 'NASDAQ', currency: 'USD', units: '1' }])
  await s.tick()
  const tiingo = () => s.market.asked.filter((request) => request.url.includes('api.tiingo.com')).length
  expect(tiingo()).toBe(1)
  // The last Holding of it goes, as when its Private Account's Member leaves.
  await s.finance.deleteFrom('holding').execute()
  await s.later(1)
  await s.later(1)
  expect(tiingo()).toBe(1)
})
