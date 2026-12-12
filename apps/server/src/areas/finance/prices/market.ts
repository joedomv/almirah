import type { AlmirahRun, Outbound } from '../../../core/core.ts'
import { newId } from '../../../core/db/id.ts'
import type { Limited, Scoped } from '../../../core/visibility/visibility.ts'
import type { Tables } from '../schema/tables.ts'
import { SECURITY_NAME } from '../statements/holdings.ts'
import { amfi } from './amfi.ts'
import { bse } from './bse.ts'
import { addDays, weekdayBefore, weekdays } from './days.ts'
import { ecb } from './ecb.ts'
import { fbil } from './fbil.ts'
import { FeedFailed, type FeedName, type PriceFeed, type Quote, type RateFeed, type Read } from './feeds.ts'
import { nps } from './nps.ts'
import { nse } from './nse.ts'
import { rbi } from './rbi.ts'
import { tiingo, US_EXCHANGES } from './tiingo.ts'

// The daily market data job (HLD-11 to HLD-15, HLD-31, HLD-33). It has no Viewer: it reads and writes only the tables it
// names (ADR 0004). What leaves the server says nothing about what is held (review findings 3, 5): every public file is
// fetched each day whether or not anything is held, and history is asked over a fixed calendar window, from 1 January of
// last year, whoever holds what since when; files are filtered here, and only held Instruments' prices are kept (HLD-12).
// Tiingo is the stated exception: it is asked only for held tickers, from 1 January of the year each was first held.

export const MARKET_EVERY_MS = 24 * 60 * 60_000
/** The tables the market job names, and the only ones it can reach (ADR 0004). */
export const MARKET_TABLES = ['instrument', 'price', 'fx_rate', 'price_day', 'price_feed'] as const
/** The file feeds, in the order an Instrument they all list is given to one: an exchange's close before a NAV. */
const FILE_FEEDS: PriceFeed[] = [nse, bse, amfi, nps]
/** USD/INR: RBI's reference rate, then FBIL's, then the ECB's cross rate (HLD-15). */
const RATE_FEEDS: RateFeed[] = [rbi, fbil, ecb]
/** Days a run looks back for files it has not seen, the first time and after a gap. */
const CATCH_UP = 10
/** Past days' files a feed fetches in one run before it stops and the job runs again (HLD-33). */
const BACKFILL = 400
/** A run stops asking after this long, well within the job runner's ten-minute lease, and runs again (review finding 13). */
export const RUN_MS = 5 * 60_000

type Shared = Limited<Tables>
type Instrument = Awaited<ReturnType<typeof instrumentsOf>>[number]

const instrumentsOf = (shared: Shared) => shared.selectFrom('instrument').select(['id', 'isin', 'ticker', 'exchange', 'name', 'currency', 'feed', 'wanted_from', 'priced_from', 'named_from']).execute()
/** The fixed start of the history window: 1 January of last year (review finding 5). */
export const historyFrom = (today: string) => `${Number(today.slice(0, 4)) - 1}-01-01`

/** One run: each feed tried at most once a day, then past days' files, until done or out of time. */
export const marketRun =
  (today: () => string, now: () => number) =>
  async ({ tables: shared, get, operatorKey }: AlmirahRun<Tables>): Promise<'more' | void> => {
    if (!get) return
    const day = today()
    const deadline = now() + RUN_MS
    const late = () => now() >= deadline
    let more = false
    for (const feed of FILE_FEEDS) {
      if (late()) return 'more'
      more = (await fileFeed(shared, get, feed, day, late)) || more
    }
    const key = await operatorKey('tiingo-api-key')
    if (key && !late()) more = (await tiingoFeed(shared, get, key, day, late)) || more
    if (!late()) await rates(shared, get, day)
    return more || late() ? 'more' : undefined
  }

async function stateOf(shared: Shared, feed: FeedName) {
  const found = await shared.selectFrom('price_feed').selectAll().where('feed', '=', feed).executeTakeFirst()
  if (found) return found
  const id = newId()
  await shared.insert('price_feed', { id, feed, newest_day: null, tried_on: null, failed_on: null, failing_since: null })
  return { id, feed, newest_day: null, tried_on: null, failed_on: null, failing_since: null, failed_days: 0, skipped: 0 }
}

/** Whether the feed was tried today already; if not, it is marked tried, so a failing feed is asked once a day (review finding 14). */
async function triedToday(shared: Shared, feed: FeedName, today: string) {
  const state = await stateOf(shared, feed)
  if (state.tried_on === today) return true
  await shared.update('price_feed', state.id, { tried_on: today })
  return false
}
const markTried = async (shared: Shared, feed: FeedName, today: string) => shared.update('price_feed', (await stateOf(shared, feed)).id, { tried_on: today })

/** HLD-31: a failure counts once for its day: the notice counts days the feed failed, not days that passed. */
async function failed(shared: Shared, feed: FeedName, today: string) {
  const state = await stateOf(shared, feed)
  if (state.failed_on === today) return
  await shared.update('price_feed', state.id, { failed_on: today, failing_since: state.failing_since ?? today, failed_days: state.failed_days + 1 })
}

/** The feed gave its file: it no longer fails, and it covers up to `newest`. */
async function succeeded(shared: Shared, feed: FeedName, newest: string | null, skipped: number) {
  const state = await stateOf(shared, feed)
  await shared.update('price_feed', state.id, { failing_since: null, failed_on: null, failed_days: 0, skipped, newest_day: newest && (!state.newest_day || newest > state.newest_day) ? newest : state.newest_day })
}

/** A feed's work: any error is that feed's failure for the day, and never stops the others. */
async function attempt(shared: Shared, feed: FeedName, today: string, work: () => Promise<boolean>): Promise<boolean> {
  try {
    return await work()
  } catch {
    await failed(shared, feed, today)
    return false
  }
}

/** HLD-13: that a feed published a file on a day (open), or has none for that weekday (a holiday). */
async function known(shared: Shared, feed: FeedName, day: string, open: boolean) {
  const had = await shared.selectFrom('price_day').select(['id', 'open']).where('feed', '=', feed).where('on_date', '=', day).executeTakeFirst()
  if (!had) await shared.insert('price_day', { id: newId(), feed, on_date: day, open: open ? 1 : 0 })
  else if (open && !had.open) await shared.update('price_day', had.id, { open: 1 })
}

/**
 * Review finding 11: a day's file holds that day's rows only, and a latest file nothing after today. Rows dated otherwise are
 * skipped and counted; a file with rows but none for the day asked is not that day's file.
 */
function dated(file: Read<Quote>, day: { is: string } | { upTo: string }): Read<Quote> {
  const rows = file.rows.filter((quote) => ('is' in day ? quote.day === day.is : quote.day <= day.upTo))
  if (file.rows.length && !rows.length) throw new FeedFailed('A feed sent a file for another day.')
  return { rows, skipped: file.skipped + file.rows.length - rows.length }
}

/**
 * HLD-12: of a file's rows, only the held Instruments' prices are kept. An Instrument no feed has priced yet is given to the
 * first that lists it. Its name becomes the feed's.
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

/**
 * A feed of whole files, held or not. Once a day: every weekday since the last file it gave (at most CATCH_UP days back), or its
 * latest file when it keeps no past ones. Then past days' files, newest first, for the Instruments it prices whose prices do
 * not yet reach the start of the history window; a day is asked again for an Instrument that came later (review finding 6).
 */
async function fileFeed(shared: Shared, get: Outbound, feed: PriceFeed, today: string, late: () => boolean): Promise<boolean> {
  if ((await stateOf(shared, feed.name)).tried_on !== today) {
    // Out of time part way: what it read is kept, and the next run goes on from the last day it read.
    let stopped = false
    const given = await attempt(shared, feed.name, today, async () => {
      const state = await stateOf(shared, feed.name)
      let skipped = 0
      let newest: string | null = null
      if (feed.day) {
        const earliest = addDays(today, -CATCH_UP)
        const from = state.newest_day && addDays(state.newest_day, 1) > earliest ? addDays(state.newest_day, 1) : earliest
        for (const day of weekdays(from, today)) {
          if (late()) {
            stopped = true
            break
          }
          // A holiday it already said it has no file for is not asked again.
          if (await shared.selectFrom('price_day').select('id').where('feed', '=', feed.name).where('on_date', '=', day).where('open', '=', 0).executeTakeFirst()) continue
          // Today's file may not be out yet, and AMFI then answers with its web page (seen 2026-12-11): today's unreadable file is
          // no failure, and is asked again tomorrow as a past day, when it is one.
          const file = day === today ? await feed.day(get, day).catch(() => null) : await feed.day(get, day)
          // No file today may only mean it is not out yet; a past weekday without one is a holiday.
          if (!file) {
            if (day < today) await known(shared, feed.name, day, false)
            continue
          }
          const read = dated(file, { is: day })
          await stored(shared, feed.name, read, feed.keyOf)
          skipped += read.skipped
          newest = day
        }
      } else if (feed.latest) {
        const read = dated(await feed.latest(get), { upTo: today })
        await stored(shared, feed.name, read, feed.keyOf)
        skipped = read.skipped
        newest = read.rows.map((quote) => quote.day).sort().at(-1) ?? null
      }
      await succeeded(shared, feed.name, newest, skipped)
      return true
    })
    // Tried today, whether it gave its files or failed: a failing feed is asked once a day.
    if (!stopped) await markTried(shared, feed.name, today)
    if (!given || stopped) return stopped
  }
  if ((await stateOf(shared, feed.name)).failed_on === today || !feed.day) return false
  return attempt(shared, feed.name, today, () => backfilled(shared, get, feed, today, late))
}

/** HLD-33: past days' files back to the window's start; true when it stopped before the end, to run again. */
async function backfilled(shared: Shared, get: Outbound, feed: PriceFeed, today: string, late: () => boolean) {
  const floor = historyFrom(today)
  for (let fetched = 0; fetched < BACKFILL; fetched++) {
    if (late()) return true
    const short = (await instrumentsOf(shared)).filter((instrument) => instrument.feed === feed.name && instrument.priced_from && instrument.priced_from > floor)
    if (!short.length) return false
    const day = short.map((instrument) => weekdayBefore(instrument.priced_from!)).sort().at(-1)!
    if (day >= floor) {
      // A holiday the feed already said it has no file for is not asked again.
      const closed = await shared.selectFrom('price_day').select('id').where('feed', '=', feed.name).where('on_date', '=', day).where('open', '=', 0).executeTakeFirst()
      const file = closed ? null : await feed.day!(get, day)
      if (file) await stored(shared, feed.name, dated(file, { is: day }), feed.keyOf)
      else if (!closed) await known(shared, feed.name, day, false)
    }
    for (const instrument of short) if (weekdayBefore(instrument.priced_from!) === day) await shared.update('instrument', instrument.id, { priced_from: day >= floor ? day : floor })
  }
  return true
}

/**
 * HLD-14: Tiingo, once a day, per US ticker held, with the operator's key: from 1 January of the year the ticker was first
 * held when its prices do not reach that far, else from its newest price. Its open days are the days it gave; a weekday
 * missing between them, a holiday.
 */
async function tiingoFeed(shared: Shared, get: Outbound, key: string, today: string, late: () => boolean): Promise<boolean> {
  const mine = (await instrumentsOf(shared)).filter((instrument) => (instrument.feed === null || instrument.feed === 'tiingo') && tiingo.keyOf(instrument) && instrument.wanted_from)
  if (!mine.length || (await triedToday(shared, 'tiingo', today))) return false
  return attempt(shared, 'tiingo', today, async () => {
    let skipped = 0
    for (const instrument of mine) {
      if (late()) return true
      const yearStart = `${instrument.wanted_from!.slice(0, 4)}-01-01`
      const newest = (await shared.selectFrom('price').select('on_date').where('instrument_id', '=', instrument.id).orderBy('on_date', 'desc').executeTakeFirst())?.on_date
      const from = !instrument.priced_from || instrument.priced_from > yearStart || !newest ? yearStart : addDays(newest, 1)
      if (from > today) continue
      const file = dated(await tiingo.between(get, key, instrument.ticker!, from, today), { upTo: today })
      skipped += file.skipped
      await stored(shared, 'tiingo', file, (held) => (held.id === instrument.id ? instrument.ticker : null))
      const days = file.rows.map((quote) => quote.day).sort()
      if (days.length) for (const day of weekdays(days[0]!, days.at(-1)!)) if (!days.includes(day)) await known(shared, 'tiingo', day, false)
      if (days.length) await shared.update('instrument', instrument.id, { feed: 'tiingo', priced_from: yearStart })
    }
    await succeeded(shared, 'tiingo', null, skipped)
    return false
  })
}

/**
 * HLD-11, HLD-15: INR for one USD each weekday of the history window, the whole fixed range asked each time. A weekday after
 * the newest rate kept, or before the oldest, is a gap: RBI first; what it leaves is asked of FBIL, then of the ECB. Each is
 * tried at most once a day, so a gap nobody filled is asked again the next day (review finding 8). RBI's rate replaces a
 * fallback's; a fallback fills only what is missing. A weekday between two kept rates is a holiday and asks nothing.
 */
async function rates(shared: Shared, get: Outbound, today: string) {
  const floor = historyFrom(today)
  const yesterday = addDays(today, -1)
  const gap = async () => {
    const kept = await shared.selectFrom('fx_rate').select((eb) => [eb.fn.min('on_date').as('oldest'), eb.fn.max('on_date').as('newest')]).where('currency', '=', 'USD').executeTakeFirst()
    if (!kept?.oldest || !kept.newest) return weekdays(floor, yesterday)
    return [...weekdays(floor, addDays(kept.oldest, -1)), ...weekdays(addDays(kept.newest, 1), yesterday)]
  }
  for (const feed of RATE_FEEDS) {
    if (!(await gap()).length) return
    if (await triedToday(shared, feed.name, today)) continue
    await attempt(shared, feed.name, today, async () => {
      const file = await feed.between(get, floor, today)
      for (const { day, rate } of file.rows) {
        const had = await shared.selectFrom('fx_rate').select(['id', 'rate', 'source']).where('currency', '=', 'USD').where('on_date', '=', day).executeTakeFirst()
        if (!had) await shared.insert('fx_rate', { id: newId(), currency: 'USD', on_date: day, rate, source: feed.name })
        else if (feed.name === 'rbi' && (had.rate !== rate || had.source !== 'rbi')) await shared.update('fx_rate', had.id, { rate, source: 'rbi' })
      }
      await succeeded(shared, feed.name, file.rows.map((row) => row.day).sort().at(-1) ?? null, file.skipped)
      return true
    })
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
/** Distinct days a feed fails on before every Full Member is told (HLD-31). */
const FAILED_DAYS = 3

/**
 * HLD-31: the feeds that have failed on three distinct days or more, and since when. The public feeds are asked whatever is
 * held, so their failure tells nobody anything; Tiingo's is shown only to a Viewer who sees a Holding it prices (review
 * finding 3).
 */
export async function failingFeeds(scoped: Pick<Scoped<Tables>, 'selectFrom'>) {
  const feeds = await scoped.selectFrom('price_feed').select(['feed', 'failing_since', 'failed_days']).where('failed_days', '>=', FAILED_DAYS).orderBy('feed').execute()
  const seesUs = async () => (await scoped.selectFrom('holding').innerJoin('instrument', 'instrument.id', 'holding.instrument_id').select('holding.id').where('instrument.exchange', 'in', [...US_EXCHANGES]).where('instrument.ticker', 'is not', null).limit(1).executeTakeFirst()) !== undefined
  const shown = feeds.some((feed) => feed.feed === 'tiingo') && !(await seesUs()) ? feeds.filter((feed) => feed.feed !== 'tiingo') : feeds
  return shown.map(({ feed, failing_since, failed_days }) => ({ feed, words: FEED_WORDS[feed], since: failing_since!, days: failed_days }))
}
