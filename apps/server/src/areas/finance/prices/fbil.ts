import { dayOf, FeedFailed, fileOf, type Rate, type RateFeed } from './feeds.ts'

// FBIL's own reference rates (HLD-15): keyless JSON behind its website. Its public feed lagged RBI's by about four business
// days on 2026-12-11, so it is the first fallback, not the source. FBIL allows no commercial use (the README says so).
const URL = 'https://www.fbil.org.in/wasdm/refrates/fetchfiltered'

export const fbil: RateFeed = {
  name: 'fbil',
  between: async (get, from, to) => {
    const body = await fileOf(get, 'FBIL', `${URL}?fromDate=${from}&toDate=${to}&authenticated=false`)
    let reply: unknown
    try {
      reply = JSON.parse(body?.toString('utf8') ?? '')
    } catch {
      throw new FeedFailed('FBIL sent something that is not JSON.')
    }
    if (!Array.isArray(reply)) throw new FeedFailed('FBIL sent something that is not a list of rates.')
    const rows: Rate[] = []
    let skipped = 0
    for (const item of reply as unknown[]) {
      const row = typeof item === 'object' && item !== null ? { ...item } : {}
      if (!('subProdName' in row) || row.subProdName !== 'INR / 1 USD') continue
      const date = 'processRunDate' in row && typeof row.processRunDate === 'string' ? /^(\d{4})-(\d{2})-(\d{2}) 00:00:00$/.exec(row.processRunDate) : null
      const day = date && dayOf(date[1]!, Number(date[2]), date[3]!)
      // A JSON number of four decimals: its shortest decimal form is the one FBIL printed.
      const rate = 'rate' in row && typeof row.rate === 'number' && row.rate > 0 && row.rate < 1e6 ? String(row.rate) : null
      if (!day || !rate || !/^\d+(\.\d{1,6})?$/.test(rate) || day < from || day > to) {
        skipped++
        continue
      }
      rows.push({ day, rate })
    }
    return { rows, skipped }
  },
}
