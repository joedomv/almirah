import { expect, test } from 'vitest'
import type { TextItem } from '../../../core/core.ts'
import { inflatingPdf, madeUpPdf, startSignedIn, type Cipher } from '../../../test-support.ts'
import { cdslCasPages } from './cdsl-cas.fixture.ts'

type As = Awaited<ReturnType<typeof startSignedIn>>['signedIn']
interface Holdings {
  onDate: string | null
  groups: { assetClass: string; valueMinor: number; holdings: { name: string; isin: string; units: string; folio: string | null; account: string; onDate: string; valueMinor: number; investedMinor: number | null }[] }[]
  asVisibleToYou: boolean
}

/** The fixture with every piece of text that `from` matches changed. */
const changed = (from: RegExp, to: string): TextItem[][] => cdslCasPages.map((page) => page.map((item) => ({ ...item, text: item.text.replace(from, to) })))
/** The same CAS a month later. */
const november = changed(/31-10-2026/g, '30-11-2026').map((page) => page.map((item) => ({ ...item, text: item.text.replace('to 31-Oct-2026', 'to 30-Nov-2026').replace('01-Oct-2026', '01-Nov-2026') })))

async function start() {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const upload = async (as: As, pdf: Uint8Array, isPrivate = false) => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(pdf)], 'cas.pdf', { type: 'application/pdf' }))
    form.set('private', String(isPrivate))
    const res = await s.app.request('/api/documents', as({ method: 'POST', body: form }))
    expect(res.status).toBe(201)
  }
  /** The statements job's next run, five minutes on. */
  const read = async () => {
    s.clock.now += 5 * 60_000
    await s.jobs.tick()
  }
  const holdings = async (as: As, query = ''): Promise<Holdings> => (await s.app.request(`/api/finance/holdings${query}`, as())).json()
  const accounts = async (as: As): Promise<{ accounts: { id: string; name: string; kind: string; institution: string | null; balanceMinor: number | null; private: boolean }[] }> => (await s.app.request('/api/finance/accounts', as())).json()
  const review = async (as: As): Promise<{ items: { kind: string }[] }> => (await s.app.request('/api/review', as())).json()
  return { ...s, asRavi, upload, read, holdings, accounts, review }
}

const october = [
  {
    assetClass: 'equity',
    valueMinor: 23_983_500,
    holdings: [
      { id: expect.any(String), name: 'MADE-UP FOODS LIMITED', isin: 'INE9MU201016', units: '1200.000', folio: null, account: 'EXAMPLE BROKING LIMITED demat', onDate: '2026-10-31', valueMinor: 5_466_000, investedMinor: null, currency: 'INR' },
      { id: expect.any(String), name: 'MADE-UP INDUSTRIES LIMITED', isin: 'INE9MU101018', units: '150.000', folio: null, account: 'EXAMPLE BROKING LIMITED demat', onDate: '2026-10-31', valueMinor: 18_517_500, investedMinor: null, currency: 'INR' },
    ],
  },
  {
    assetClass: 'mutual_fund',
    valueMinor: 17_648_913,
    holdings: [
      { id: expect.any(String), name: 'Made-up Flexi Cap Fund - Direct Plan - Growth', isin: 'INF9MU201CD3', units: '523.456', folio: '1234567/89', account: 'Mutual funds', onDate: '2026-10-31', valueMinor: 5_169_913, investedMinor: 4_321_000, currency: 'INR' },
      { id: expect.any(String), name: 'Made-up Liquid Fund - Direct Plan - Growth Option', isin: 'INF9MU301EF2', units: '12.345', folio: '9100000001', account: 'Mutual funds', onDate: '2026-10-31', valueMinor: 2_469_000, investedMinor: 2_345_600, currency: 'INR' },
      { id: expect.any(String), name: 'MADE-UP MF-MADE-UP NIFTY 50 ETF', isin: 'INF9MU101AB3', units: '400.000', folio: null, account: 'EXAMPLE BROKING LIMITED demat', onDate: '2026-10-31', valueMinor: 10_010_000, investedMinor: null, currency: 'INR' },
    ],
  },
  {
    assetClass: 'bond',
    valueMinor: 6_123_450,
    holdings: [{ id: expect.any(String), name: 'GOVERNMENT OF INDIA SOVEREIGN GOLD BOND 2026 SERIES I', isin: 'IN0020MU0015', units: '10.000', folio: null, account: 'EXAMPLE BROKING LIMITED demat', onDate: '2026-10-31', valueMinor: 6_123_450, investedMinor: null, currency: 'INR' }],
  },
]

test('a depository CAS gives the expected Holdings on the statement\'s date, by asset class: one Account per demat account, one for all the mutual funds (acceptance 1; HLD-1 to HLD-3, HLD-5)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  await s.read()
  expect(await s.holdings(s.signedIn)).toEqual({ onDate: null, groups: october, asVisibleToYou: false })
  // The Accounts, each with the value the statement states as its Balance snapshot. The demat account that holds nothing is none.
  const accounts = (await s.accounts(s.signedIn)).accounts.filter((account) => account.kind === 'investment')
  expect(accounts.map(({ name, institution, balanceMinor, private: isPrivate }) => ({ name, institution, balanceMinor, isPrivate }))).toEqual([
    { name: 'EXAMPLE BROKING LIMITED demat', institution: 'EXAMPLE BROKING LIMITED', balanceMinor: 40_116_950, isPrivate: false },
    { name: 'Mutual funds', institution: null, balanceMinor: 7_638_913, isPrivate: false },
  ])
  // The Document's Capture is done with, and nothing waits in Review.
  expect((await s.review(s.signedIn)).items).toEqual([])
})

test('each statement adds a dated set of Holdings to the same Accounts, and earlier sets are kept as history (HLD-4)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  await s.read()
  await s.upload(s.signedIn, await madeUpPdf(november))
  await s.read()
  const now = await s.holdings(s.signedIn)
  expect(now.groups.flatMap((group) => group.holdings.map((holding) => holding.onDate))).toEqual(Array(6).fill('2026-11-30'))
  expect((await s.accounts(s.signedIn)).accounts.filter((account) => account.kind === 'investment')).toHaveLength(2)
  // As of a day in November before the new statement: October's set.
  expect(await s.holdings(s.signedIn, '?on=2026-11-15')).toEqual({ onDate: '2026-11-15', groups: october, asVisibleToYou: false })
  expect((await s.holdings(s.signedIn, '?on=2026-10-30')).groups).toEqual([])
})

test("what a Private CAS gives is its Owner's alone: Private Accounts, seen by no other Member (HLD-9)", async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages), true)
  await s.read()
  expect((await s.holdings(s.signedIn)).groups).toEqual(october)
  expect((await s.accounts(s.signedIn)).accounts.filter((account) => account.kind === 'investment').every((account) => account.private)).toBe(true)
  expect(await s.holdings(s.asRavi)).toEqual({ onDate: null, groups: [], asVisibleToYou: true })
})

test('a statement no reader can read is kept as a Document and raises a Review item for its Owner, and makes no Holdings (HLD-10)', async () => {
  const s = await start()
  // A CAS whose holdings do not add up, and a PDF that is no statement any reader knows.
  await s.upload(s.signedIn, await madeUpPdf(changed(/^54,660\.00$/, '54,600.00')))
  await s.upload(s.signedIn, await madeUpPdf('Made-up letter about nothing'))
  await s.read()
  expect((await s.review(s.signedIn)).items).toEqual([{ id: expect.any(String), kind: 'finance.statement-unread' }, { id: expect.any(String), kind: 'finance.statement-unread' }])
  expect((await s.review(s.asRavi)).items).toEqual([])
  expect((await s.holdings(s.signedIn)).groups).toEqual([])
  const documents: { documents: unknown[] } = await (await s.app.request('/api/documents', s.signedIn())).json()
  expect(documents.documents).toHaveLength(2)
  // Read once: the next run leaves them be.
  await s.read()
  expect((await s.review(s.signedIn)).items).toHaveLength(2)
})

test.each<Cipher>(['RC4', 'AES-128', 'AES-256'])('a CAS locked with %s is read once its Owner gives the password, which is kept for the next (acceptance 3)', async (cipher) => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages, { password: 'ABCDE' + '1234F', cipher }))
  await s.read()
  expect((await s.holdings(s.signedIn)).groups).toEqual([])
  const given = await s.app.request('/api/documents/passwords', s.signedIn({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'ABCDE' + '1234F' }) }))
  expect(given.status).toBe(200)
  await s.read()
  expect((await s.holdings(s.signedIn)).groups).toEqual(october)
  // The next month's opens with the password already stored.
  await s.upload(s.signedIn, await madeUpPdf(november, { password: 'ABCDE' + '1234F', cipher }))
  await s.read()
  expect((await s.holdings(s.signedIn)).groups[0]!.holdings[0]!.onDate).toBe('2026-11-30')
})

test('a hostile PDF fails cleanly into Review: one too large to open, and one dressed as a CAS that is not one (HLD-10, CAP-30)', async () => {
  const s = await start()
  await s.upload(s.signedIn, inflatingPdf(600))
  const forged = [[...cdslCasPages[0]!, ...Array.from({ length: 2_000 }, (_, i) => ({ x: 20, y: 800 - (i % 700), text: i % 2 ? 'DP Name :' : 'Grand Total 1.00 2.00' }))]]
  await s.upload(s.signedIn, await madeUpPdf(forged))
  await s.read()
  expect((await s.review(s.signedIn)).items.map((item) => item.kind).sort()).toEqual(['document.unreadable', 'finance.statement-unread'])
  expect((await s.holdings(s.signedIn)).groups).toEqual([])
  expect((await s.app.request('/api/finance/holdings', s.signedIn())).status).toBe(200)
}, 60_000)
