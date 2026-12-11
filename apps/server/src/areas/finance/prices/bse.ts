import { fileOf, ISIN, type PriceFeed } from './feeds.ts'
import { readBhavcopy } from './udiff.ts'

// BSE's daily bhavcopy: a plain CSV per trading day. For a day with no file BSE answers 200 with a web page, whose headers
// (whitespace after a header's value, seen 2026-12-11) Node's HTTP parser refuses before any of it is read.
const urlOf = (day: string) => `https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_${day.replaceAll('-', '')}_F_0000.CSV`

/** The request failed because the reply's headers could not be parsed: BSE's page for a day with no file. */
const unparsable = (e: unknown) => e instanceof TypeError && e.cause instanceof Error && e.cause.name === 'HTTPParserError'

export const bse: PriceFeed = {
  name: 'bse',
  keyOf: ({ isin }) => (isin && ISIN.test(isin) ? isin : null),
  day: async (get, day) => {
    const body = await fileOf(get, 'BSE', urlOf(day)).catch((e: unknown) => {
      if (unparsable(e)) return null
      throw e
    })
    return body && readBhavcopy(body.toString('latin1'), 'BSE')
  },
}
