import type { Outbound } from '../../../core/core.ts'
import { FeedFailed, fileOf, type Quote, type Read } from './feeds.ts'

// Tiingo's end-of-day prices (HLD-14), asked per ticker with the self-hoster's own key: the one feed that is told which
// Instruments the family holds (the spec and Manage → Sources say so). The key goes in a header, never in the address.
// Unverified against a real reply: built to Tiingo's documented layout (research/us-stocks-fx.md).

/** A US ticker as Tiingo takes it: letters, digits, a dot or a dash. */
export const TICKER = /^[A-Z][A-Z0-9.-]{0,9}$/
/** The US exchanges a ticker Tiingo prices may be listed on; `US` when the source names no exchange (INDmoney's emails, HLD-7). */
export const US_EXCHANGES = ['NYSE', 'NASDAQ', 'NYSEARCA', 'AMEX', 'BATS', 'US'] as const

export const tiingo = {
  name: 'tiingo' as const,
  keyOf: ({ ticker, exchange }: { ticker: string | null; exchange: string | null }) => (ticker && exchange && (US_EXCHANGES as readonly string[]).includes(exchange) && TICKER.test(ticker) ? ticker : null),
  async between(get: Outbound, key: string, ticker: string, from: string, to: string): Promise<Read<Quote>> {
    if (!TICKER.test(ticker)) throw new FeedFailed('Not a ticker Tiingo knows.')
    const url = `https://api.tiingo.com/tiingo/daily/${ticker.toLowerCase()}/prices?startDate=${from}&endDate=${to}&format=json`
    const body = await fileOf(get, 'Tiingo', url, { headers: { authorization: `Token ${key}`, 'content-type': 'application/json' } })
    // 404: Tiingo does not know the ticker.
    if (!body) return { rows: [], skipped: 0 }
    let reply: unknown
    try {
      reply = JSON.parse(body.toString('utf8'))
    } catch {
      throw new FeedFailed('Tiingo sent something that is not JSON.')
    }
    if (!Array.isArray(reply)) throw new FeedFailed('Tiingo sent something that is not a list of prices.')
    const rows: Quote[] = []
    let skipped = 0
    for (const item of reply as unknown[]) {
      const row = typeof item === 'object' && item !== null ? { ...item } : {}
      const date = 'date' in row && typeof row.date === 'string' ? /^(\d{4}-\d{2}-\d{2})T00:00:00(\.000)?Z$/.exec(row.date)?.[1] : undefined
      // A JSON number: its shortest decimal form is the one Tiingo printed, for the cents and fractions a close has.
      const close = 'close' in row && typeof row.close === 'number' && Number.isFinite(row.close) && row.close > 0 && row.close < 1e9 ? String(row.close) : undefined
      if (!date || !close || !/^\d+(\.\d{1,8})?$/.test(close) || date < from || date > to) {
        skipped++
        continue
      }
      rows.push({ key: ticker, day: date, price: close, name: null })
    }
    return { rows, skipped }
  },
}
