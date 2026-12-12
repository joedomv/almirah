import { deflateRawSync } from 'node:zlib'
import type { Outbound } from '../../../core/core.ts'
import { monthName, type FeedName } from './feeds.ts'
import { rbiForm, udiffHeader } from './samples.ts'

// For tests: every market data host the Almirah asks, answering with made-up files in each feed's real layout. Nothing
// here reaches the internet.

/** A zip holding one deflated file, as NSE sends its bhavcopy. */
export function zipOf(name: string, text: string) {
  const data = Buffer.from(text)
  const packed = deflateRawSync(data)
  const file = Buffer.from(name)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(8, 8)
  local.writeUInt32LE(packed.length, 18)
  local.writeUInt32LE(data.length, 22)
  local.writeUInt16LE(file.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(8, 10)
  central.writeUInt32LE(packed.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(file.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + file.length, 12)
  end.writeUInt32LE(local.length + file.length + packed.length, 16)
  return Buffer.concat([local, file, packed, central, file, end])
}

interface Quoted {
  price: string
  name: string
}

export function createFakeMarket() {
  /** `feed day` → key → quote. A day with no entry has no file (a holiday). */
  const files = new Map<string, Map<string, Quoted>>()
  /** Day → INR for one USD, by each rate feed. */
  const rates = { rbi: new Map<string, string>(), fbil: new Map<string, string>(), ecb: new Map<string, string>() }
  const down = new Set<FeedName>()
  const asked: { url: string; method: string; headers: Record<string, string> }[] = []
  /** Days whose file prints another day in its rows: `feed day` → the day printed. */
  const misdated = new Map<string, string>()
  /** `feed day` answered with the feed's web page, as AMFI answers for a day whose report is not out yet. */
  const notYet = new Set<string>()
  const hooks = { during: (_url: string) => {} }
  /** The body of every POST. */
  const sent: string[] = []

  const fileOf = (feed: string, day: string) => files.get(`${feed} ${day}`)
  const ok = (body: string | Buffer) => ({ status: 200, body: Buffer.from(body) })
  const missing = { status: 404, body: Buffer.from('Not found') }
  const udiff = (exchange: string, day: string, quotes: Map<string, Quoted>) =>
    [udiffHeader, ...[...quotes].map(([isin, { price, name }], i) => `${day},${day},CM,${exchange},STK,${90000 + i},${isin},MADEUP${i},EQ,,,,,${name},${price},${price},${price},${price},${price},${price},,${price},,,1,1.00,1,F1,1,,,,,`)].join('\r\n') + '\r\n'

  const get: Outbound = async (address, init = {}) => {
    asked.push({ url: address, method: init.method ?? 'GET', headers: init.headers ?? {} })
    hooks.during(address)
    if (init.body) sent.push(init.body)
    const url = new URL(address)
    const feed: FeedName | undefined = (
      {
        'nsearchives.nseindia.com': 'nse',
        'www.bseindia.com': 'bse',
        'portal.amfiindia.com': 'amfi',
        'npstrust.org.in': 'nps',
        'api.tiingo.com': 'tiingo',
        'www.rbi.org.in': 'rbi',
        'www.fbil.org.in': 'fbil',
        'www.ecb.europa.eu': 'ecb',
      } as const
    )[url.host]
    if (!feed) throw new Error(`The fake market does not serve ${url.host}.`)
    if (down.has(feed)) return { status: 503, body: Buffer.from('made-up outage') }
    if (feed === 'nse' || feed === 'bse') {
      const day = /_(\d{4})(\d{2})(\d{2})_F_/.exec(url.pathname)!.slice(1).join('-')
      const quotes = fileOf(feed, day)
      if (!quotes) return feed === 'nse' ? missing : ok('<!DOCTYPE html><html><body>made-up page</body></html>')
      const text = udiff(feed.toUpperCase(), misdated.get(`${feed} ${day}`) ?? day, quotes)
      return ok(feed === 'nse' ? zipOf('bhavcopy.csv', text) : text)
    }
    if (feed === 'amfi') {
      const [d, mon, y] = url.searchParams.get('frmdt')!.split('-')
      const day = `${y}-${String(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(mon!) + 1).padStart(2, '0')}-${d}`
      if (notYet.has(`amfi ${day}`)) return ok('\r\n\r\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Frameset//EN"><html><body>Made-up page</body></html>')
      const quotes = fileOf('amfi', day)
      // AMFI's answer for a day with no NAVs: its header and nothing else.
      if (!quotes) return ok('Scheme Code;Scheme Name;Plan;Option;ISIN Div Payout/ISIN Growth;ISIN Div Reinvestment;Net Asset Value;Date\r\n')
      const asked = `${d}-${monthName(Number(day.slice(5, 7)))}-${y}`
      const lines = [...quotes].map(([isin, { price, name }], i) => `${990000 + i};${name};Direct Plan;GROWTH;${isin};;${price};${asked}`)
      return ok(['Scheme Code;Scheme Name;Plan;Option;ISIN Div Payout/ISIN Growth;ISIN Div Reinvestment;Net Asset Value;Date', '', 'Made-up Mutual Fund', '', ...lines].join('\r\n') + '\r\n')
    }
    if (feed === 'nps') {
      const latest = [...files.keys()].filter((key) => key.startsWith('nps ')).sort().at(-1)
      const day = latest?.slice(4)
      const rows = latest ? [...files.get(latest)!].map(([id, { price, name }], i) => `${i + 1}\t${day}\tMade-up Pension Fund Pvt. Ltd.\t${id}\t${name}\t${price}`) : []
      return ok(['ID\tDATE OF NAV\tPFM NAME\tSCHEME ID\tSCHEME NAME\tNAV VALUE', ...rows].join('\n') + '\n')
    }
    if (feed === 'tiingo') {
      const ticker = /\/daily\/([^/]+)\/prices/.exec(url.pathname)![1]!.toUpperCase()
      const from = url.searchParams.get('startDate')!
      const to = url.searchParams.get('endDate')!
      const rows = [...files]
        .filter(([key, quotes]) => key.startsWith('tiingo ') && quotes.has(ticker) && key.slice(7) >= from && key.slice(7) <= to)
        .map(([key, quotes]) => ({ date: `${key.slice(7)}T00:00:00.000Z`, close: Number(quotes.get(ticker)!.price), adjClose: Number(quotes.get(ticker)!.price), divCash: 0, splitFactor: 1 }))
        .sort((a, b) => a.date.localeCompare(b.date))
      return ok(JSON.stringify(rows))
    }
    const inRange = (source: Map<string, string>, from: string, to: string) => [...source].filter(([day]) => day >= from && day <= to).sort(([a], [b]) => b.localeCompare(a))
    if (feed === 'rbi') {
      if (init.method !== 'POST') return ok(rbiForm)
      const form = new URLSearchParams(init.body)
      const iso = (ddmmyyyy: string) => ddmmyyyy.split('/').reverse().join('-')
      const cells = inRange(rates.rbi, iso(form.get('txtFromDate')!), iso(form.get('txtToDate')!))
        .map(([day, rate]) => `<tr><td height="20" >${day.split('-').reverse().join('/')}</td><td height="20" align="right">${rate}</td></tr>`)
        .join('')
      return ok(`<table><tr><td class="tableheader"><b>Date</b></td><td class="tableheader"> <b>USD (INR / 1 USD) </b></td></tr>${cells}</table>`)
    }
    if (feed === 'fbil') {
      const rows = inRange(rates.fbil, url.searchParams.get('fromDate')!, url.searchParams.get('toDate')!).map(([day, rate]) => ({ processRunDate: `${day} 00:00:00`, subProdName: 'INR / 1 USD', displayTime: `${day} 13:00:00`, rate: Number(rate), comments: '' }))
      return ok(JSON.stringify(rows))
    }
    // The ECB's whole history, a zipped CSV of euro rates, newest first; a USD of 1 makes the INR column INR for a USD.
    const lines = [...rates.ecb].sort(([a], [b]) => b.localeCompare(a)).map(([day, rate]) => `${day},1,170,N/A,${rate},`)
    return ok(zipOf('eurofxref-hist.csv', ['Date,USD,JPY,BGN,INR,', ...lines].join('\n') + '\n'))
  }

  return {
    get,
    asked,
    sent,
    /** A feed's price for one key (an ISIN, an NPS scheme id or a US ticker) on one day: that day then has a file. */
    price(feed: 'nse' | 'bse' | 'amfi' | 'nps' | 'tiingo', day: string, key: string, price: string, name = `MADE-UP ${key}`) {
      const file = files.get(`${feed} ${day}`) ?? new Map<string, Quoted>()
      file.set(key, { price, name })
      files.set(`${feed} ${day}`, file)
    },
    /** A day with a file that does not list `key`. */
    open(feed: 'nse' | 'bse' | 'amfi' | 'nps' | 'tiingo', day: string) {
      files.set(`${feed} ${day}`, files.get(`${feed} ${day}`) ?? new Map())
    },
    /** INR for one USD on a day, as `feed` publishes it. */
    rate(day: string, rate: string, feed: keyof typeof rates = 'rbi') {
      rates[feed].set(day, rate)
    },
    down: (feed: FeedName) => void down.add(feed),
    /** The file for `day` prints `printed` as its rows' day. */
    misdate: (feed: 'nse' | 'bse', day: string, printed: string) => void misdated.set(`${feed} ${day}`, printed),
    /** Runs on every request, before it is answered: a test moves the clock there. */
    hooks,
    /** `day`'s report is not out yet: the feed answers with its web page. */
    notYet: (feed: 'amfi', day: string) => void notYet.add(`${feed} ${day}`),
    up: (feed: FeedName) => void down.delete(feed),
  }
}
export type FakeMarket = ReturnType<typeof createFakeMarket>
