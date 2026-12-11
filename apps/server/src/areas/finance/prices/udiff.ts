import { columns, dayOf, FeedFailed, ISIN, priceOf, type Quote, type Read } from './feeds.ts'

// The exchanges' common bhavcopy (UDiFF) CSV: one row per ISIN and series, the day's close in ClsPric.

const WANTED = { day: 'TradDt', isin: 'ISIN', series: 'SctySrs', name: 'FinInstrmNm', close: 'ClsPric' }

/** Null when the text has no bhavcopy header at all: a page an exchange sends for a day without a file. */
export function readBhavcopy(text: string, exchange: string): Read<Quote> | null {
  const lines = text.split(/\r?\n/)
  const header = columns(lines[0] ?? '', ',', WANTED)
  if (!header) {
    if (/^\s*</.test(text)) return null
    throw new FeedFailed(`${exchange} sent a file without its header.`)
  }
  const byIsin = new Map<string, Quote & { series: string }>()
  let skipped = 0
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue
    // No cell of the file is quoted: a name with a comma would shift every cell after it, and is skipped.
    const cells = line.split(',')
    const at = (key: keyof typeof WANTED) => cells[header.at[key]!]?.trim() ?? ''
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(at('day'))
    const day = date && dayOf(date[1]!, Number(date[2]), date[3]!)
    const price = priceOf(at('close'))
    if (cells.length !== header.width || !day || !price || !ISIN.test(at('isin'))) {
      skipped++
      continue
    }
    const quote = { key: at('isin'), day, price, name: at('name') || null, series: at('series') }
    const had = byIsin.get(quote.key)
    // NSE lists a security once per series it traded in: the rolling segment (EQ) is its price.
    if (!had || (had.series !== 'EQ' && quote.series === 'EQ')) byIsin.set(quote.key, quote)
  }
  return { rows: [...byIsin.values()].map(({ series: _, ...quote }) => quote), skipped }
}
