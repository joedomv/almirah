import { deflateRawSync } from 'node:zlib'
import { expect, test } from 'vitest'
import type { Outbound, OutboundInit } from '../../../core/core.ts'
import { amfi } from './amfi.ts'
import { bse } from './bse.ts'
import { ecb } from './ecb.ts'
import { fbil } from './fbil.ts'
import { FeedFailed } from './feeds.ts'
import { nps } from './nps.ts'
import { nse } from './nse.ts'
import { rbi } from './rbi.ts'
import { amfiDay, amfiLatest, bseDay, bseNoFile, ecbRates, fbilRates, npsLatest, nseDay, rbiForm, rbiRates, tiingoPrices } from './samples.ts'
import { tiingo } from './tiingo.ts'

/** A made-up internet: what each URL answers, and every request asked. */
function internet(answers: Record<string, string | Buffer | number>) {
  const asked: { url: string; init: OutboundInit | undefined }[] = []
  const get: Outbound = async (url, init) => {
    asked.push({ url, init })
    const answer = answers[url]
    if (answer === undefined) return { status: 404, body: Buffer.from('Not found') }
    if (typeof answer === 'number') return { status: answer, body: Buffer.alloc(0) }
    return { status: 200, body: Buffer.from(answer) }
  }
  return { get, asked }
}

/** A zip holding one deflated file, as NSE sends its bhavcopy. */
function zipOf(name: string, text: string) {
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
  const centralAt = local.length + file.length + packed.length
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + file.length, 12)
  end.writeUInt32LE(centralAt, 16)
  return Buffer.concat([local, file, packed, central, file, end])
}

test('AMFI: the latest NAV of every scheme by each of its ISINs, with its public name; a row without a NAV is skipped and counted (HLD-11)', async () => {
  const web = internet({ 'https://portal.amfiindia.com/spages/NAVAll.txt': amfiLatest })
  expect(await amfi.latest!(web.get)).toEqual({
    rows: [
      { key: 'INF9MU201CD3', day: '2026-12-09', price: '101.2345', name: 'Made-up Flexi Cap Fund - Direct Plan - Growth Option' },
      { key: 'INF9MU301EF2', day: '2026-12-09', price: '2010.5000', name: 'Made-up Liquid Fund - Direct Plan - Growth Option' },
      { key: 'INF9MU999AA1', day: '2026-12-09', price: '12.3400', name: 'Made-up Other Fund - Regular Plan - IDCW Option' },
      { key: 'INF9MU999AB9', day: '2026-12-09', price: '12.3400', name: 'Made-up Other Fund - Regular Plan - IDCW Option' },
    ],
    skipped: 2,
  })
})

test('AMFI: one past day from the history report, whose columns are in another order; a day with no NAVs has no file (HLD-33)', async () => {
  const day = 'https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx?frmdt=01-Jun-2026&todt=01-Jun-2026'
  const web = internet({ [day]: amfiDay, 'https://portal.amfiindia.com/DownloadNAVHistoryReport_Po.aspx?frmdt=07-Jun-2026&todt=07-Jun-2026': '\r\n' })
  expect(await amfi.day!(web.get, '2026-06-01')).toEqual({
    rows: [
      { key: 'INF9MU201CD3', day: '2026-06-01', price: '98.7600', name: 'Made-up Flexi Cap Fund - Direct Plan - GROWTH' },
      { key: 'INF9MU301EF2', day: '2026-06-01', price: '1990.2500', name: 'Made-up Liquid Fund - Direct Plan - GROWTH' },
    ],
    skipped: 1,
  })
  expect(await amfi.day!(web.get, '2026-06-07')).toBeNull()
})

test('NSE: a day\'s bhavcopy, unzipped; the EQ series is preferred, a broken row is skipped and counted, a day with no file is none', async () => {
  const web = internet({ 'https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_20261209_F_0000.csv.zip': zipOf('BhavCopy_NSE_CM_0_0_0_20261209_F_0000.csv', nseDay) })
  expect(await nse.day!(web.get, '2026-12-09')).toEqual({
    rows: [
      { key: 'INE9MU101018', day: '2026-12-09', price: '1234.50', name: 'MADE-UP INDUSTRIES LIMITED' },
      { key: 'INE9MU201016', day: '2026-12-09', price: '45.60', name: 'MADE-UP FOODS LIMITED' },
      { key: 'INF9MU101AB3', day: '2026-12-09', price: '25.11', name: 'MADE-UP NIFTY 50 ETF' },
      { key: 'IN0020MU0015', day: '2026-12-09', price: '12811.39', name: '2.5%GOLDBONDS2026SR-I' },
    ],
    skipped: 2,
  })
  expect(await nse.day!(web.get, '2026-12-05')).toBeNull()
})

test('NSE: a zip that is not one, or one that would unpack past the limit, fails without a crash', async () => {
  const web = internet({
    'https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_20261209_F_0000.csv.zip': 'made-up, not a zip',
    'https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_20261210_F_0000.csv.zip': zipOf('big.csv', 'x'.repeat(65 * 1024 * 1024)),
  })
  await expect(nse.day!(web.get, '2026-12-09')).rejects.toBeInstanceOf(FeedFailed)
  await expect(nse.day!(web.get, '2026-12-10')).rejects.toBeInstanceOf(FeedFailed)
})

test('BSE: a day\'s bhavcopy; the web page it answers for a day with no file is none', async () => {
  const web = internet({
    'https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_20261209_F_0000.CSV': bseDay,
    'https://www.bseindia.com/download/BhavCopy/Equity/BhavCopy_BSE_CM_0_0_0_20261206_F_0000.CSV': bseNoFile,
  })
  expect(await bse.day!(web.get, '2026-12-09')).toEqual({
    rows: [
      { key: 'INE9MU101018', day: '2026-12-09', price: '1234.40', name: 'MADE-UP INDUSTRIES LTD.' },
      { key: 'INE9MU601010', day: '2026-12-09', price: '10.25', name: 'MADE-UP BSE ONLY LTD.' },
    ],
    skipped: 0,
  })
  expect(await bse.day!(web.get, '2026-12-06')).toBeNull()
})

test('NPS Trust: the latest NAV of each scheme by its scheme id; a scheme without one is skipped and counted', async () => {
  const web = internet({ 'https://npstrust.org.in/nav-report-excel': npsLatest })
  expect(await nps.latest!(web.get)).toEqual({
    rows: [
      { key: 'SM990001', day: '2026-12-09', price: '59.1477', name: 'MADE-UP PENSION FUND SCHEME E - TIER I' },
      { key: 'SM990002', day: '2026-12-09', price: '31.0042', name: 'MADE-UP PENSION FUND SCHEME G - TIER I' },
    ],
    skipped: 1,
  })
  expect(nps.keyOf({ isin: null, ticker: 'SM990001', exchange: 'NPS' })).toBe('SM990001')
})

test('Tiingo: one ticker\'s closes for a range, asked with the self-hoster\'s key in a header, never in the address (HLD-14)', async () => {
  const url = 'https://api.tiingo.com/tiingo/daily/made/prices?startDate=2026-12-07&endDate=2026-12-09&format=json'
  const web = internet({ [url]: tiingoPrices })
  expect(await tiingo.between(web.get, 'made-up-key', 'MADE', '2026-12-07', '2026-12-09')).toEqual({
    rows: [
      { key: 'MADE', day: '2026-12-07', price: '190.12', name: null },
      { key: 'MADE', day: '2026-12-08', price: '191.5', name: null },
    ],
    skipped: 1,
  })
  expect(web.asked[0]!.init?.headers).toEqual({ authorization: 'Token made-up-key', 'content-type': 'application/json' })
  expect(web.asked[0]!.url).not.toContain('made-up-key')
})

test('RBI: the reference rate archive is asked for a range by posting its form back (HLD-11, HLD-15)', async () => {
  const page = 'https://www.rbi.org.in/scripts/ReferenceRateArchive.aspx'
  const posted: string[] = []
  const web = internet({})
  const get: Outbound = async (url, init) => {
    await web.get(url, init)
    if (init?.method === 'POST') posted.push(init.body ?? '')
    return { status: 200, body: Buffer.from(init?.method === 'POST' ? rbiRates : rbiForm) }
  }
  expect(await rbi.between(get, '2026-12-01', '2026-12-09')).toEqual({
    rows: [
      { day: '2026-12-09', rate: '88.1234' },
      { day: '2026-12-08', rate: '88.0500' },
      { day: '2026-12-04', rate: '87.9001' },
    ],
    skipped: 1,
  })
  expect(web.asked.map((request) => [request.url, request.init?.method ?? 'GET'])).toEqual([
    [page, 'GET'],
    [page, 'POST'],
  ])
  expect(Object.fromEntries(new URLSearchParams(posted[0]))).toEqual({
    __VIEWSTATE: 'made-up-view-state',
    __VIEWSTATEGENERATOR: 'MADEUP01',
    __EVENTVALIDATION: 'made-up-validation',
    chkUSD: 'on',
    txtFromDate: '01/12/2026',
    txtToDate: '09/12/2026',
    btnSubmit: ' GO ',
  })
})

test('FBIL: the USD rate of each day in a range; other pairs are not rows (HLD-15)', async () => {
  const web = internet({ 'https://www.fbil.org.in/wasdm/refrates/fetchfiltered?fromDate=2026-12-01&toDate=2026-12-09&authenticated=false': fbilRates })
  expect(await fbil.between(web.get, '2026-12-01', '2026-12-09')).toEqual({
    rows: [
      { day: '2026-12-04', rate: '87.9001' },
      { day: '2026-12-03', rate: '87.8' },
    ],
    skipped: 1,
  })
})

test('ECB: INR per USD worked out exactly from the euro rates of the last 90 days, within the range asked (HLD-15)', async () => {
  const web = internet({ 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml': ecbRates })
  expect(await ecb.between(web.get, '2026-12-01', '2026-12-09')).toEqual({
    rows: [
      { day: '2026-12-09', rate: '88.000000' },
      { day: '2026-12-08', rate: '88.000000' },
    ],
    skipped: 1,
  })
  expect((await ecb.between(web.get, '2026-12-09', '2026-12-09')).rows).toHaveLength(1)
})

test('a feed that answers with an error or with something that is not its file fails, without a crash', async () => {
  const web = internet({ 'https://portal.amfiindia.com/spages/NAVAll.txt': 503, 'https://npstrust.org.in/nav-report-excel': '<html>made-up portal page</html>' })
  await expect(amfi.latest!(web.get)).rejects.toBeInstanceOf(FeedFailed)
  await expect(nps.latest!(web.get)).rejects.toBeInstanceOf(FeedFailed)
  const garbage = internet({ 'https://portal.amfiindia.com/spages/NAVAll.txt': amfiLatest.split('\r\n')[0] + '\r\n' + ';;;;;;;\r\n'.repeat(50_000) })
  expect((await amfi.latest!(garbage.get)).skipped).toBe(50_000)
})
