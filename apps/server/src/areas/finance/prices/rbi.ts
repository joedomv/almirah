import { dayOf, FeedFailed, fileOf, priceOf, type Rate, type RateFeed } from './feeds.ts'

// RBI's reference rate archive (HLD-11): an ASP.NET page whose form is posted back, with its hidden fields, for a range of
// days (dd/mm/yyyy). Verified 2026-12-11: the post needs no cookie. The rates come back as one line of table cells.
const PAGE = 'https://www.rbi.org.in/scripts/ReferenceRateArchive.aspx'
const HIDDEN = ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION'] as const
/** The hidden fields of a form are a few kilobytes; anything longer is not RBI's page. */
const FIELD = /^[A-Za-z0-9+/=_-]{1,20000}$/

const ddmmyyyy = (day: string) => day.split('-').reverse().join('/')

export const rbi: RateFeed = {
  name: 'rbi',
  between: async (get, from, to) => {
    const form = (await fileOf(get, 'RBI', PAGE))?.toString('utf8') ?? ''
    const fields = HIDDEN.map((name) => [name, new RegExp(`name="${name}" id="${name}" value="([^"]*)"`).exec(form)?.[1]] as const)
    if (fields.some(([, value]) => value === undefined || !FIELD.test(value))) throw new FeedFailed('RBI\'s page has no form to ask with.')
    const body = new URLSearchParams([...fields.map(([name, value]) => [name, value!]), ['chkUSD', 'on'], ['txtFromDate', ddmmyyyy(from)], ['txtToDate', ddmmyyyy(to)], ['btnSubmit', ' GO ']])
    const page = (await fileOf(get, 'RBI', PAGE, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() }))?.toString('utf8') ?? ''
    if (!page.includes('USD (INR / 1 USD)')) throw new FeedFailed('RBI answered without its table of rates.')
    const rows: Rate[] = []
    let skipped = 0
    // Each row: a cell with the day, then a cell with the rate.
    for (const [, date, cell] of page.matchAll(/<tr><td[^>]{0,80}>\s{0,10}(\d{2}\/\d{2}\/\d{4})\s{0,10}<\/td><td[^>]{0,80}>([^<]{0,40})<\/td><\/tr>/g)) {
      const [d, m, y] = date!.split('/')
      const day = dayOf(y!, Number(m), d!)
      const rate = priceOf(cell)
      if (!day || !rate || day < from || day > to) {
        skipped++
        continue
      }
      rows.push({ day, rate })
    }
    return { rows, skipped }
  },
}
