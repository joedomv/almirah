import { quotient } from './decimal.ts'
import { columns, dayOf, FeedFailed, fileOf, priceOf, type Rate, type RateFeed } from './feeds.ts'
import { unzipped } from './nse.ts'

// The ECB's euro reference rates (HLD-15), the last fallback: INR per USD is INR per euro over USD per euro, which differs
// from FBIL's rate by up to about 0.3% (research/us-stocks-fx.md). Its whole history, one zipped CSV of about 650 KB (checked
// 2026-12-11), so any range can be filled from one request; rows outside the range asked are not read.
const HISTORY = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.zip'

export const ecb: RateFeed = {
  name: 'ecb',
  between: async (get, from, to) => {
    const zip = await fileOf(get, 'ECB', HISTORY)
    if (!zip) throw new FeedFailed('The ECB has no history file.')
    const lines = unzipped(zip, 'The ECB').toString('utf8').split(/\r?\n/)
    const header = columns(lines[0] ?? '', ',', { day: 'Date', usd: 'USD', inr: 'INR' })
    if (!header) throw new FeedFailed('The ECB sent a file without its header.')
    const rows: Rate[] = []
    let skipped = 0
    for (const line of lines.slice(1)) {
      if (!line.trim()) continue
      const cells = line.split(',')
      const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(cells[header.at.day!] ?? '')
      const day = date && dayOf(date[1]!, Number(date[2]), date[3]!)
      if (day && (day < from || day > to)) continue
      const [usd, inr] = [priceOf(cells[header.at.usd!]), priceOf(cells[header.at.inr!])]
      if (!day || !usd || !inr) {
        skipped++
        continue
      }
      rows.push({ day, rate: quotient(inr, usd, 6) })
    }
    return { rows, skipped }
  },
}
