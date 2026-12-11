import { fileOf, ISIN, type PriceFeed } from './feeds.ts'
import { readBhavcopy } from './udiff.ts'

// BSE's daily bhavcopy: a plain CSV per trading day. For a day with no file BSE answers 200 with a web page.
const urlOf = (day: string) => `https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_${day.replaceAll('-', '')}_F_0000.CSV`

export const bse: PriceFeed = {
  name: 'bse',
  keyOf: ({ isin }) => (isin && ISIN.test(isin) ? isin : null),
  day: async (get, day) => {
    const body = await fileOf(get, 'BSE', urlOf(day))
    return body && readBhavcopy(body.toString('latin1'), 'BSE')
  },
}
