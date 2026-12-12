import { SafeError, type Outbound } from '../../../core/core.ts'

// The market data feeds (HLD-11, HLD-15, ADR 0005): each a small adapter over one public file or API. A feed's reply is
// untrusted: it is read strictly, a row that does not have the shape is skipped and counted, and nothing in it is ever run.

/** One Instrument's price on one day, by the key the feed uses for it, with the name the feed publishes for it. */
export interface Quote {
  key: string
  day: string
  /** An exact decimal, as the file prints it. */
  price: string
  name: string | null
}
/** INR for one USD on one day, an exact decimal. */
export interface Rate {
  day: string
  rate: string
}
/** What a file gave: its rows, and how many rows it had that were not read. */
export interface Read<T> {
  rows: T[]
  skipped: number
}

export type PriceFeedName = 'nse' | 'bse' | 'amfi' | 'nps'
export type FeedName = PriceFeedName | 'tiingo' | 'rbi' | 'fbil' | 'ecb'

/** What a feed needs of an Instrument to know whether it prices it. */
export interface Keyed {
  isin: string | null
  ticker: string | null
  exchange: string | null
}

/** A feed of whole public files: the latest one, and one for a past day where the feed keeps them. */
export interface PriceFeed {
  name: PriceFeedName
  /** The key this feed's rows carry for the Instrument, or null when the feed cannot price it. */
  keyOf(instrument: Keyed): string | null
  latest?(get: Outbound): Promise<Read<Quote>>
  /** Null when the feed has no file for that day: a holiday. */
  day?(get: Outbound, day: string): Promise<Read<Quote> | null>
}
/** A feed of the USD/INR reference rate, for a range of days. */
export interface RateFeed {
  name: 'rbi' | 'fbil' | 'ecb'
  between(get: Outbound, from: string, to: string): Promise<Read<Rate>>
}

/** A feed did not give its file: it answered with an error, or with something that is not its file. */
export class FeedFailed extends SafeError {}

/** A price as files print one: digits, at most one point; never zero. */
export const priceOf = (text: string | undefined): string | null => {
  const trimmed = text?.trim() ?? ''
  return /^\d{1,9}(\.\d{1,8})?$/.test(trimmed) && /[1-9]/.test(trimmed) ? trimmed : null
}
export const ISIN = /^IN[A-Z0-9]{9}\d$/

/** `YYYY-MM-DD` when the parts name a day that exists, else null. */
export function dayOf(year: string, month: string | number, day: string): string | null {
  const m = typeof month === 'number' ? month : MONTHS.indexOf(month.toLowerCase()) + 1
  if (!/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(day) || m < 1 || m > 12) return null
  const date = new Date(Date.UTC(Number(year), m - 1, Number(day)))
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === Number(day) ? date.toISOString().slice(0, 10) : null
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
export const monthName = (month: number) => MONTHS[month - 1]!.replace(/^./, (c) => c.toUpperCase())

/** The body of a file: null for a 404 (no such file), FeedFailed for any other answer but 200. */
export async function fileOf(get: Outbound, feed: string, url: string, init?: Parameters<Outbound>[1]): Promise<Buffer | null> {
  const reply = await get(url, init)
  if (reply.status === 404) return null
  if (reply.status !== 200) throw new FeedFailed(`${feed} answered ${reply.status}.`)
  return reply.body
}

/** A line of separated cells, by the header's names (spaces and case ignored), so a feed's column order may change. */
export function columns(header: string, separator: string, wanted: Record<string, string>) {
  const names = header.split(separator).map((name) => name.replace(/\s+/g, '').toLowerCase())
  const at = Object.fromEntries(Object.entries(wanted).map(([key, name]) => [key, names.indexOf(name.replace(/\s+/g, '').toLowerCase())]))
  if (Object.values(at).some((index) => index < 0)) return null
  return { width: names.length, at }
}
