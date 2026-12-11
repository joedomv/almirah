import type { AlmirahRun, Outbound } from '../../../core/core.ts'
import { newId } from '../../../core/db/id.ts'
import type { Limited } from '../../../core/visibility/visibility.ts'
import type { Tables } from '../schema/tables.ts'
import { SECURITY_NAME } from '../statements/holdings.ts'
import { amfi } from './amfi.ts'
import { bse } from './bse.ts'
import { addDays, weekdayBefore, weekdayOnOrBefore, weekdays } from './days.ts'
import { ecb } from './ecb.ts'
import { fbil } from './fbil.ts'
import type { FeedName, PriceFeed, Quote, RateFeed, Read } from './feeds.ts'
import { nps } from './nps.ts'
import { nse } from './nse.ts'
import { rbi } from './rbi.ts'
import { tiingo } from './tiingo.ts'

// The daily market data job (HLD-11 to HLD-15, HLD-31, HLD-33): no Member's work, so it sees only the shared lists
// (Instruments, prices, rates) and never a Holding. Whole public files are fetched and filtered here, so no request says
// what the family holds; Tiingo, asked per ticker with the operator's own key, is the one exception (HLD-14).

export const MARKET_EVERY_MS = 24 * 60 * 60_000
/** The file feeds, in the order an Instrument they all list is given to one: an exchange's close before a NAV. */
const FILE_FEEDS: PriceFeed[] = [nse, bse, amfi, nps]
/** USD/INR: RBI's reference rate, then FBIL's, then the ECB's cross rate (HLD-15). */
const RATE_FEEDS: RateFeed[] = [rbi, fbil, ecb]
/** Days a run looks back for files it has not seen, the first time and after a gap. */
const CATCH_UP = 10
/** Past days' files a run fetches per feed for price history before it stops and runs again (HLD-33). */
const BACKFILL = 30
/** How far back rates are kept when no foreign Instrument asks for more. */
const RATE_DAYS = 400

/** The tables the market job names, and the only ones it can reach (ADR 0004). */
export const MARKET_TABLES = ['instrument', 'price', 'fx_rate', 'price_day', 'price_feed'] as const
type Shared = Limited<Tables>
type Instrument = Awaited<ReturnType<typeof instrumentsOf>>[number]

const instrumentsOf = (shared: Shared) => shared.selectFrom('instrument').select(['id', 'isin', 'ticker', 'exchange', 'name', 'currency', 'feed', 'wanted_from', 'priced_from', 'named_from']).execute()

/** One run: each feed fetched at most once a day, then past days for price history, a bounded number at a time. */
export const marketRun =
  (today: () => string) =>
  async ({ tables: shared, get, operatorKey }: AlmirahRun<Tables>): Promise<'more' | void> => {
    if (!get) return
    const day = today()
    let more = false
    for (const feed of FILE_FEEDS) more = (await attempt(shared, feed.name, day, () => fileFeed(shared, get, feed, day))) || more
    const key = await operatorKey('tiingo-api-key')
    if (key) more = (await attempt(shared, 'tiingo', day, () => tiingoFeed(shared, get, key, day))) || more
    await rates(shared, get, day)
    return more ? 'more' : undefined
  }

/** A feed's work: a failure is noted on the feed (HLD-31) and never stops the others. Only a FeedFailed's words are kept. */
async function attempt(shared: Shared, feed: FeedName, today: string, work: () => Promise<boolean>): Promise<boolean> {
  try {
    return await work()
  } catch {
    const state = await stateOf(shared, feed)
    await shared.update('price_feed', state.id, { failing_since: state.failing_since ?? today })
    return false
  }
}

async function stateOf(shared: Shared, feed: FeedName) {
  const found = await shared.selectFrom('price_feed').selectAll().where('feed', '=', feed).executeTakeFirst()
  if (found) return found
  const id = newId()
  await shared.insert('price_feed', { id, feed, newest_day: null, checked_on: null, failing_since: null })
  return { id, feed, newest_day: null, checked_on: null, failing_since: null, skipped: 0 }
}

/** The feed gave its file: it no longer fails, it was asked today, and it covers up to `newest`. */
async function succeeded(shared: Shared, feed: FeedName, today: string, newest: string | null, skipped: number) {
  const state = await stateOf(shared, feed)
  await shared.update('price_feed', state.id, { failing_since: null, checked_on: today, skipped, newest_day: newest && (!state.newest_day || newest > state.newest_day) ? newest : state.newest_day })
}

/** HLD-13: that a feed published a file on a day (open), or has none for that weekday (a holiday). */
async function known(shared: Shared, feed: FeedName, day: string, open: boolean) {
  const had = await shared.selectFrom('price_day').select(['id', 'open']).where('feed', '=', feed).where('on_date', '=', day).executeTakeFirst()
  if (!had) await shared.insert('price_day', { id: newId(), feed, on_date: day, open: open ? 1 : 0 })
  else if (open && !had.open) await shared.update('price_day', had.id, { open: 1 })
}

/**
 * HLD-12: of a file's rows, only the held Instruments' prices are kept. An Instrument no feed has priced yet is given to the
 * first that lists it, its history then fetched back from the day it was first priced. Its name becomes the feed's.
 */
async function stored(shared: Shared, feed: FeedName, file: Read<Quote>, keyOf: (instrument: Instrument) => string | null) {
  const instruments = (await instrumentsOf(shared)).filter((instrument) => instrument.feed === null || instrument.feed === feed)
  const byKey = new Map(instruments.flatMap((instrument) => (keyOf(instrument) ? [[keyOf(instrument)!, instrument] as const] : [])))
  for (const day of new Set(file.rows.map((quote) => quote.day))) await known(shared, feed, day, true)
  for (const quote of file.rows) {
    const instrument = byKey.get(quote.key)
    if (!instrument) continue
    const patch: { feed?: FeedName; priced_from?: string; name?: string; named_from?: FeedName } = {}
    if (instrument.feed === null) Object.assign(patch, { feed, priced_from: quote.day })
    if (quote.name && SECURITY_NAME.test(quote.name) && (instrument.named_from ?? feed) === feed && instrument.name !== quote.name) Object.assign(patch, { name: quote.name, named_from: feed })
    if (Object.keys(patch).length) {
      await shared.update('instrument', instrument.id, patch)
      Object.assign(instrument, patch)
    }
    const had = await shared.selectFrom('price').select(['id', 'price']).where('instrument_id', '=', instrument.id).where('on_date', '=', quote.day).executeTakeFirst()
    if (!had) await shared.insert('price', { id: newId(), instrument_id: instrument.id, on_date: quote.day, price: quote.price, source: feed })
    else if (had.price !== quote.price) await shared.update('price', had.id, { price: quote.price, source: feed })
  }
}

/** The weekday on or before the day an Instrument was first held: its history goes back that far (HLD-33). */
const floorOf = (instrument: Instrument) => (instrument.wanted_from ? weekdayOnOrBefore(instrument.wanted_from) : null)

/**
 * A feed of whole files. Daily: every weekday since the last file it gave (or the last few, the first time), or its latest
 * file when it keeps no past ones. Then, for Instruments it prices whose history does not reach back to the day they were
 * first held, past days' files, newest first, at most BACKFILL a run. Asks nothing while it prices nothing held.
 */
async function fileFeed(shared: Shared, get: Outbound, feed: PriceFeed, today: string): Promise<boolean> {
  const mine = (await instrumentsOf(shared)).filter((instrument) => (instrument.feed === null || instrument.feed === feed.name) && feed.keyOf(instrument))
  if (!mine.length) return false
  const state = await stateOf(shared, feed.name)
  if (state.checked_on !== today) {
    let skipped = 0
    let newest: string | null = null
    if (feed.day) {
      const from = state.newest_day ? addDays(state.newest_day, 1) : addDays(today, -CATCH_UP)
      for (const day of weekdays(from < addDays(today, -CATCH_UP) ? addDays(today, -CATCH_UP) : from, today)) {
        const file = await feed.day(get, day)
        // No file today may only mean it is not out yet; a past weekday without one is a holiday.
        if (!file) {
          if (day < today) await known(shared, feed.name, day, false)
          continue
        }
        await stored(shared, feed.name, file, feed.keyOf)
        skipped += file.skipped
        newest = day
      }
    } else if (feed.latest) {
      const file = await feed.latest(get)
      await stored(shared, feed.name, file, feed.keyOf)
      skipped = file.skipped
      newest = file.rows.map((quote) => quote.day).sort().at(-1) ?? null
    }
    await succeeded(shared, feed.name, today, newest, skipped)
  }
  if (!feed.day) return false
  for (let fetched = 0; fetched < BACKFILL; fetched++) {
    // Instruments whose prices start after the weekday they were first held on; the newest gap first.
    const short = (await instrumentsOf(shared)).filter((instrument) => instrument.feed === feed.name && instrument.priced_from && floorOf(instrument) && instrument.priced_from > floorOf(instrument)!)
    if (!short.length) return false
    const day = short.map((instrument) => weekdayBefore(instrument.priced_from!)).sort().at(-1)!
    // A day the feed has answered for already holds every held Instrument it listed.
    const answered = await shared.selectFrom('price_day').select('id').where('feed', '=', feed.name).where('on_date', '=', day).executeTakeFirst()
    const file = answered ? undefined : await feed.day(get, day)
    if (file) await stored(shared, feed.name, file, feed.keyOf)
    else if (file === null) await known(shared, feed.name, day, false)
    for (const instrument of short) if (weekdayBefore(instrument.priced_from!) === day) await shared.update('instrument', instrument.id, { priced_from: day })
  }
  return true
}

/**
 * HLD-14: Tiingo, per US ticker held, with the operator's key: from the weekday it was first held when its history does not
 * reach that far, else from its newest price. Its open days are the days it gave; a weekday missing between them, a holiday.
 */
async function tiingoFeed(shared: Shared, get: Outbound, key: string, today: string): Promise<boolean> {
  const state = await stateOf(shared, 'tiingo')
  if (state.checked_on === today) return false
  const mine = (await instrumentsOf(shared)).filter((instrument) => (instrument.feed === null || instrument.feed === 'tiingo') && tiingo.keyOf(instrument) && floorOf(instrument))
  let skipped = 0
  for (const instrument of mine) {
    const floor = floorOf(instrument)!
    const newest = (await shared.selectFrom('price').select('on_date').where('instrument_id', '=', instrument.id).orderBy('on_date', 'desc').executeTakeFirst())?.on_date
    const from = !instrument.priced_from || instrument.priced_from > floor || !newest ? floor : addDays(newest, 1)
    if (from > today) continue
    const file = await tiingo.between(get, key, instrument.ticker!, from, today)
    skipped += file.skipped
    await stored(shared, 'tiingo', file, (held) => (held.id === instrument.id ? instrument.ticker : null))
    const days = file.rows.map((quote) => quote.day).sort()
    if (days.length) for (const day of weekdays(days[0]!, days.at(-1)!)) if (!days.includes(day)) await known(shared, 'tiingo', day, false)
    if (days.length) await shared.update('instrument', instrument.id, { feed: 'tiingo', priced_from: floor })
  }
  await succeeded(shared, 'tiingo', today, null, skipped)
  return false
}

/**
 * HLD-11, HLD-15: INR for one USD each day, from the newest kept up to today, and back to the earliest day a USD Instrument
 * was held (at least RATE_DAYS). RBI first; when it fails, FBIL; when that fails, the ECB.
 */
async function rates(shared: Shared, get: Outbound, today: string) {
  const kept = await shared.selectFrom('fx_rate').select((eb) => [eb.fn.min('on_date').as('oldest'), eb.fn.max('on_date').as('newest')]).where('currency', '=', 'USD').executeTakeFirst()
  const wanted = (await instrumentsOf(shared)).filter((instrument) => instrument.currency === 'USD' && instrument.wanted_from).map((instrument) => instrument.wanted_from!)
  const floor = [addDays(today, -RATE_DAYS), ...wanted].sort()[0]!
  const ranges: [string, string][] = []
  if (!kept?.oldest || !kept.newest) ranges.push([floor, today])
  else {
    if (floor < kept.oldest) ranges.push([floor, addDays(kept.oldest, -1)])
    if (kept.newest < today) ranges.push([addDays(kept.newest, 1), today])
  }
  for (const [from, to] of ranges) {
    for (const feed of RATE_FEEDS) {
      const given = await attempt(shared, feed.name, today, async () => {
        const file = await feed.between(get, from, to)
        for (const { day, rate } of file.rows) {
          const had = await shared.selectFrom('fx_rate').select(['id', 'rate']).where('currency', '=', 'USD').where('on_date', '=', day).executeTakeFirst()
          if (!had) await shared.insert('fx_rate', { id: newId(), currency: 'USD', on_date: day, rate, source: feed.name })
          else if (had.rate !== rate) await shared.update('fx_rate', had.id, { rate, source: feed.name })
        }
        await succeeded(shared, feed.name, today, file.rows.map((row) => row.day).sort().at(-1) ?? null, file.skipped)
        return true
      })
      if (given) break
    }
  }
}

/** Each feed in words a Member reads (HLD-31). */
const FEED_WORDS: Record<FeedName, string> = {
  nse: 'NSE\'s daily prices',
  bse: 'BSE\'s daily prices',
  amfi: 'AMFI\'s mutual fund NAVs',
  nps: 'NPS Trust\'s NAVs',
  tiingo: 'Tiingo\'s US prices',
  rbi: 'RBI\'s USD/INR rate',
  fbil: 'FBIL\'s USD/INR rate',
  ecb: 'the ECB\'s exchange rates',
}

/** HLD-31: the feeds that have failed on three days or more in a row, and since when. */
export async function failingFeeds(read: Pick<Shared, 'selectFrom'>, today: string) {
  const feeds = await read.selectFrom('price_feed').select(['feed', 'failing_since']).where('failing_since', '<=', addDays(today, -2)).orderBy('feed').execute()
  return feeds.map(({ feed, failing_since }) => ({ feed, words: FEED_WORDS[feed], since: failing_since! }))
}
