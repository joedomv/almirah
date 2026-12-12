import { columns, dayOf, FeedFailed, fileOf, priceOf, type PriceFeed, type Quote } from './feeds.ts'

// NPS Trust's daily NAVs: named `.xls`, really tab-separated text. Only the latest is published as a file, so past days
// have no NPS price (HLD-33 tags them). An NPS scheme has no ISIN: its Instrument is the scheme id on exchange `NPS`.
const LATEST = 'https://npstrust.org.in/nav-report-excel'
const WANTED = { day: 'DATE OF NAV', id: 'SCHEME ID', name: 'SCHEME NAME', nav: 'NAV VALUE' }

export const nps: PriceFeed = {
  name: 'nps',
  keyOf: ({ ticker, exchange }) => (exchange === 'NPS' && ticker && /^SM\d{6}$/.test(ticker) ? ticker : null),
  latest: async (get) => {
    const lines = ((await fileOf(get, 'NPS Trust', LATEST))?.toString('utf8') ?? '').split(/\r?\n/)
    const header = columns(lines[0] ?? '', '\t', WANTED)
    if (!header) throw new FeedFailed('NPS Trust sent a file without its header.')
    const rows: Quote[] = []
    let skipped = 0
    for (const line of lines.slice(1)) {
      if (!line.trim()) continue
      const cells = line.split('\t').map((cell) => cell.trim())
      const at = (key: keyof typeof WANTED) => cells[header.at[key]!] ?? ''
      const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(at('day'))
      const day = date && dayOf(date[1]!, Number(date[2]), date[3]!)
      const price = priceOf(at('nav'))
      if (cells.length !== header.width || !day || !price || !/^SM\d{6}$/.test(at('id'))) {
        skipped++
        continue
      }
      rows.push({ key: at('id'), day, price, name: at('name') || null })
    }
    return { rows, skipped }
  },
}
