import { inflateRawSync } from 'node:zlib'
import { FeedFailed, fileOf, ISIN, type PriceFeed } from './feeds.ts'
import { readBhavcopy } from './udiff.ts'

// NSE's daily bhavcopy: one zip per trading day, none on a holiday (404). Verified 2026-12-11 with the server's own
// User-Agent; NSE has blocked bare clients before.
const urlOf = (day: string) => `https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_${day.replaceAll('-', '')}_F_0000.csv.zip`

/** The most a day's file may unpack to: the real one is about 1 MB. */
const UNZIPPED_BYTES = 64 * 1024 * 1024

/** The one file in a zip, found through its central directory; anything else is not the feed's file. */
export function unzipped(zip: Buffer, feed = 'NSE'): Buffer {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0 || end + 22 > zip.length) throw new FeedFailed(`${feed} sent something that is not a zip.`)
  const central = zip.readUInt32LE(end + 16)
  if (central + 46 > zip.length || zip.readUInt32LE(central) !== 0x02014b50) throw new FeedFailed(`${feed} sent a broken zip.`)
  const method = zip.readUInt16LE(central + 10)
  const size = zip.readUInt32LE(central + 20)
  const local = zip.readUInt32LE(central + 42)
  if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw new FeedFailed(`${feed} sent a broken zip.`)
  const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
  const packed = zip.subarray(start, start + size)
  if (method === 0) return packed
  if (method !== 8) throw new FeedFailed(`${feed} sent a zip packed in an unknown way.`)
  try {
    return inflateRawSync(packed, { maxOutputLength: UNZIPPED_BYTES })
  } catch {
    throw new FeedFailed(`${feed} sent a zip that does not unpack within the limit.`)
  }
}

export const nse: PriceFeed = {
  name: 'nse',
  keyOf: ({ isin }) => (isin && ISIN.test(isin) ? isin : null),
  day: async (get, day) => {
    const zip = await fileOf(get, 'NSE', urlOf(day))
    return zip && readBhavcopy(unzipped(zip).toString('latin1'), 'NSE')
  },
}
