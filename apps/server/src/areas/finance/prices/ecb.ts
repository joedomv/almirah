import { quotient } from './decimal.ts'
import { dayOf, FeedFailed, fileOf, priceOf, type Rate, type RateFeed } from './feeds.ts'

// The ECB's euro reference rates (HLD-15), the last fallback: INR per USD is INR per euro over USD per euro, which differs
// from FBIL's rate by up to about 0.3% (research/us-stocks-fx.md). Its file covers the last 90 days only.
const LAST_90_DAYS = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml'

export const ecb: RateFeed = {
  name: 'ecb',
  between: async (get, from, to) => {
    const xml = (await fileOf(get, 'ECB', LAST_90_DAYS))?.toString('utf8') ?? ''
    if (!xml.includes('<gesmes:Envelope')) throw new FeedFailed('The ECB sent something that is not its rates.')
    const rows: Rate[] = []
    let skipped = 0
    // Each day: <Cube time='YYYY-MM-DD'> then one <Cube currency='…' rate='…'/> per currency, then </Cube>.
    for (const [, time, cubes] of xml.matchAll(/<Cube time=['"]([^'"]{0,20})['"]>([\s\S]{0,4000}?)<\/Cube>/g)) {
      const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(time!)
      const day = date && dayOf(date[1]!, Number(date[2]), date[3]!)
      if (day && (day < from || day > to)) continue
      const rateOf = (currency: string) => priceOf(new RegExp(`<Cube currency=['"]${currency}['"] rate=['"]([^'"]{0,20})['"]/>`).exec(cubes!)?.[1])
      const usd = rateOf('USD')
      const inr = rateOf('INR')
      if (!day || !usd || !inr) {
        skipped++
        continue
      }
      rows.push({ day, rate: quotient(inr, usd, 6) })
    }
    return { rows, skipped }
  },
}
