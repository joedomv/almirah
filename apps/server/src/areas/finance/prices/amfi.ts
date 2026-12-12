import { columns, dayOf, FeedFailed, fileOf, ISIN, monthName, priceOf, type PriceFeed, type Quote, type Read } from './feeds.ts'

// AMFI's NAV history report, one day at a time, so a day the fetch missed is fetched later like any other
// (research/indian-investments.md). `www.amfiindia.com` redirects to `portal.amfiindia.com`, another host, so the portal is
// asked directly. Its NAVAll.txt, the latest NAVs only, reads the same way (checked 2026-12-11), but cannot fill a missed day.
const HISTORY = 'https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx'

const WANTED = { growth: 'ISIN Div Payout/ISIN Growth', reinvest: 'ISIN Div Reinvestment', name: 'Scheme Name', plan: 'Plan', option: 'Option', nav: 'Net Asset Value', date: 'Date' }

/** AMFI's files: semicolon cells under a header, with fund-house and category lines (no semicolon) between. */
function read(text: string): Read<Quote> {
  const lines = text.split(/\r?\n/)
  const header = columns(lines[0] ?? '', ';', WANTED)
  if (!header) throw new FeedFailed('AMFI sent a file without its header.')
  const rows: Quote[] = []
  let skipped = 0
  for (const line of lines.slice(1)) {
    if (!line.includes(';')) continue
    const cells = line.split(';').map((cell) => cell.trim())
    const at = (key: keyof typeof WANTED) => cells[header.at[key]!]
    const date = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(at('date') ?? '')
    const day = date && dayOf(date[3]!, date[2]!, date[1]!)
    const price = priceOf(at('nav'))
    const isins = [at('growth'), at('reinvest')].filter((isin): isin is string => isin !== undefined && ISIN.test(isin))
    if (cells.length !== header.width || !day || !price || !isins.length) {
      skipped++
      continue
    }
    const name = [at('name'), at('plan'), at('option')].filter((part) => part && part !== '-').join(' - ')
    for (const key of isins) rows.push({ key, day, price, name })
  }
  return { rows, skipped }
}

export const amfi: PriceFeed = {
  name: 'amfi',
  keyOf: ({ isin }) => (isin?.startsWith('INF') ? isin : null),
  day: async (get, day) => {
    const [year, month, date] = day.split('-')
    const asked = `${date}-${monthName(Number(month))}-${year}`
    const body = await fileOf(get, 'AMFI', `${HISTORY}?frmdt=${asked}&todt=${asked}`)
    if (!body) throw new FeedFailed('AMFI has no report there.')
    // Some schemes publish every day, holidays included (seen for 25 December 2025); a day with none is the header alone. A
    // page without the header, or rows none of which can be read, is a failure, never a day without NAVs (review finding 10).
    const file = read(body.toString('latin1'))
    if (file.rows.length) return file
    if (file.skipped) throw new FeedFailed('None of AMFI\'s rows for that day could be read.')
    return null
  },
}
