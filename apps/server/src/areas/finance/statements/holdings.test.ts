import { renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import type { TextItem } from '../../../core/core.ts'
import { inflatingPdf, madeUpPdf, startSignedIn, type Cipher } from '../../../test-support.ts'
import { cdslCasPages, withoutTransactions } from './cdsl-cas.fixture.ts'
import type { FinanceTables } from '../schema/tables.ts'

type As = Awaited<ReturnType<typeof startSignedIn>>['signedIn']
interface Holdings {
  onDate: string | null
  groups: { assetClass: string; valueMinor: number; holdings: { name: string; isin: string; units: string; folio: string | null; account: string; onDate: string; valueMinor: number; investedMinor: number | null }[] }[]
  asVisibleToYou: boolean
}

/** The fixture with every piece of text that `from` matches changed. */
const changed = (from: RegExp, to: string): TextItem[][] => cdslCasPages.map((page) => page.map((item) => ({ ...item, text: item.text.replace(from, to) })))
/** The same CAS a month later. */
// Its own month's transactions only: none (October's, printed again, would be outside its period).
const november = withoutTransactions(changed(/31-10-2026/g, '30-11-2026').map((page) => page.map((item) => ({ ...item, text: item.text.replace('to 31-Oct-2026', 'to 30-Nov-2026').replace('01-Oct-2026', '01-Nov-2026') }))))

async function start() {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const upload = async (as: As, pdf: Uint8Array, isPrivate = false) => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(pdf)], 'cas.pdf', { type: 'application/pdf' }))
    form.set('private', String(isPrivate))
    const res = await s.app.request('/api/documents', as({ method: 'POST', body: form }))
    expect([200, 201]).toContain(res.status)
  }
  /** The statements job's next run, five minutes on. */
  const read = async () => {
    s.clock.now += 5 * 60_000
    await s.jobs.tick()
  }
  const holdings = async (as: As, query = ''): Promise<Holdings> => (await s.app.request(`/api/finance/holdings${query}`, as())).json()
  const accounts = async (as: As): Promise<{ accounts: { id: string; name: string; kind: string; institution: string | null; balanceMinor: number | null; private: boolean }[] }> => (await s.app.request('/api/finance/accounts', as())).json()
  const review = async (as: As): Promise<{ items: { id: string; kind: string }[] }> => (await s.app.request('/api/review', as())).json()
  /** A Member's decision on a statement's Review item: `place` it anyway, or `retry` reading it. */
  const decide = (as: As, id: string, choice: 'place' | 'retry') => s.app.request(`/api/finance/statements/review/${id}`, as({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ choice }) }))
  /** Each Document Capture's status, oldest first. */
  const captures = async () => (await s.db.selectFrom('capture').select('status').where('kind', '=', 'document').orderBy('id').execute()).map((capture) => capture.status)
  return { ...s, asRavi, upload, read, holdings, accounts, review, decide, captures }
}

// As the CAS prints them; with no prices yet, each Holding is valued from it (HLD-30).
const printed = [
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
const october = printed.map((group) => ({ ...group, holdings: group.holdings.map((holding) => ({ ...holding, valuedOn: holding.onDate, tag: 'from-statement', statementValueMinor: holding.valueMinor, returns: expect.objectContaining({ units: 'statement' }) as unknown })) }))
const listed = { currency: 'INR', stale: 0, unvalued: 0, unchecked: 0 }

test('a depository CAS gives the expected Holdings on the statement\'s date, by asset class: one Account per demat account, one for all the mutual funds (acceptance 1; HLD-1 to HLD-3, HLD-5)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  await s.read()
  expect(await s.holdings(s.signedIn)).toEqual({ onDate: null, ...listed, groups: october, asVisibleToYou: false })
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
  expect(await s.holdings(s.signedIn, '?on=2026-11-15')).toEqual({ onDate: '2026-11-15', ...listed, groups: october, asVisibleToYou: false })
  expect((await s.holdings(s.signedIn, '?on=2026-10-30')).groups).toEqual([])
})

test("what a Private CAS gives is its Owner's alone: Private Accounts, seen by no other Member (HLD-9)", async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages), true)
  await s.read()
  expect((await s.holdings(s.signedIn)).groups).toEqual(october)
  expect((await s.accounts(s.signedIn)).accounts.filter((account) => account.kind === 'investment').every((account) => account.private)).toBe(true)
  expect(await s.holdings(s.asRavi)).toEqual({ onDate: null, ...listed, groups: [], asVisibleToYou: true })
})

test('a statement a reader knows but cannot read is kept as a Document and raises a Review item for its Owner, who can have it read again; a PDF no reader knows is left as it was, for a reader added later (HLD-10, #56 review findings 10, 11)', async () => {
  const s = await start()
  // A CAS whose holdings do not add up, and a PDF that is no statement any reader knows.
  await s.upload(s.signedIn, await madeUpPdf(changed(/^54,660\.00$/, '54,600.00')))
  await s.upload(s.signedIn, await madeUpPdf('Made-up letter about nothing'))
  await s.read()
  const [item] = (await s.review(s.signedIn)).items
  expect((await s.review(s.signedIn)).items).toEqual([{ id: expect.any(String), kind: 'finance.statement-unread' }])
  expect(await s.captures()).toEqual(['review', 'new'])
  expect((await s.review(s.asRavi)).items).toEqual([])
  expect((await s.holdings(s.signedIn)).groups).toEqual([])
  const documents: { documents: unknown[] } = await (await s.app.request('/api/documents', s.signedIn())).json()
  expect(documents.documents).toHaveLength(2)
  // Read once: the next run leaves them be.
  await s.read()
  expect((await s.review(s.signedIn)).items).toHaveLength(1)
  // Its Owner asks for it to be read again; it is still unread, so it is asked about again. Nobody else may.
  expect((await s.decide(s.asRavi, item!.id, 'retry')).status).toBe(404)
  const retried = await s.decide(s.signedIn, item!.id, 'retry')
  expect(await retried.json()).toEqual({ outcome: 'review' })
  expect((await s.review(s.signedIn)).items).toEqual([{ id: expect.not.stringMatching(item!.id), kind: 'finance.statement-unread' }])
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

/** The CAS with its holder's name or its CAS ID changed, or its mutual funds taken out. */
const named = (holder: string) => changed(/ASHA EXAMPLE/, holder)
const reissued = changed(/AB00000001/, 'AB00000002')
// With no transactions, so the months it is moved to follow from each other (review finding 4).
const noFunds = withoutTransactions(cdslCasPages).slice(0, 5).map((page) => page.map((item) => (item.text === '4,77,558.63' ? { ...item, text: '4,01,169.50' } : item)))
const novemberNoFunds = noFunds.map((page) => page.map((item) => ({ ...item, text: item.text.replace(/31-10-2026/g, '30-11-2026').replace('to 31-Oct-2026', 'to 30-Nov-2026').replace('01-Oct-2026', '01-Nov-2026') })))
const onDates = (holdings: Holdings) => holdings.groups.flatMap((group) => group.holdings.map((holding) => holding.onDate))

test('a Private CAS for an Account others see is not placed: its Owner is asked, and may place it there anyway (#56 review finding 1; ADR 0003)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  await s.read()
  // A month later the CAS arrives Private, as a Gmail attachment would: its Accounts are shared ones.
  await s.upload(s.signedIn, await madeUpPdf(november), true)
  await s.read()
  expect(onDates(await s.holdings(s.asRavi))).toEqual(Array(6).fill('2026-10-31'))
  expect(onDates(await s.holdings(s.signedIn))).toEqual(Array(6).fill('2026-10-31'))
  const items = (await s.review(s.signedIn)).items
  expect(items).toEqual([{ id: expect.any(String), kind: 'finance.statement-private' }])
  expect((await s.review(s.asRavi)).items).toEqual([])
  // Asha places it on the shared Accounts: her decision, so Ravi sees November now.
  expect((await s.decide(s.asRavi, items[0]!.id, 'place')).status).toBe(404)
  expect(await (await s.decide(s.signedIn, items[0]!.id, 'place')).json()).toEqual({ outcome: 'merged' })
  expect(onDates(await s.holdings(s.asRavi))).toEqual(Array(6).fill('2026-11-30'))
  expect((await s.review(s.signedIn)).items).toEqual([])
})

test('a CAS uploaded by hand that names someone else is not read until its uploader says it is theirs (#56 review finding 3)', async () => {
  const s = await start()
  await s.upload(s.asRavi, await madeUpPdf(cdslCasPages))
  await s.read()
  expect((await s.holdings(s.asRavi)).groups).toEqual([])
  const [item] = (await s.review(s.asRavi)).items
  expect(item).toEqual({ id: expect.any(String), kind: 'finance.statement-holder' })
  expect(await (await s.decide(s.asRavi, item!.id, 'place')).json()).toEqual({ outcome: 'merged' })
  expect(onDates(await s.holdings(s.asRavi))).toEqual(Array(6).fill('2026-10-31'))
})

test('a statement already read is not read again, by anyone, from the same file or another copy of it (#56 review finding 3)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  await s.read()
  // The same file from Ravi, whose Accounts are not hers; and the same statement locked, from Asha.
  await s.upload(s.asRavi, await madeUpPdf(named('RAVI EXAMPLE')))
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages, { password: 'made-up-pass', cipher: 'AES-128' }))
  await s.app.request('/api/documents/passwords', s.signedIn({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'made-up-pass' }) }))
  await s.read()
  expect(await s.captures()).toEqual(['merged', 'ignored', 'ignored'])
  expect((await s.holdings(s.asRavi)).groups.flatMap((group) => group.holdings)).toHaveLength(6)
  expect((await s.accounts(s.signedIn)).accounts.filter((account) => account.kind === 'investment')).toHaveLength(2)
  expect((await s.review(s.asRavi)).items).toEqual([])
})

test('another statement for a day already read is not put over it unasked; placed, it replaces that day\'s set and leaves every other Balance snapshot (#56 review findings 7, 9)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  await s.read()
  const demat = (await s.accounts(s.signedIn)).accounts.find((account) => account.name === 'EXAMPLE BROKING LIMITED demat')!
  // A bank statement's Balance snapshot on that day, and one a day later, as another reader would write them.
  const finance: Kysely<any> = s.db // Finance's tables are not in the core's type
  await finance.insertInto('balance_snapshot').values([{ id: 'made-up-snapshot-1', account_id: demat.id, on_date: '2026-10-31', amount_minor: 1, source: 'statement' }, { id: 'made-up-snapshot-2', account_id: demat.id, on_date: '2026-11-01', amount_minor: 2, source: 'statement' }]).execute()
  expect(onDates(await s.holdings(s.signedIn))).toEqual(Array(6).fill('2026-10-31'))
  await s.upload(s.signedIn, await madeUpPdf(reissued))
  await s.read()
  const [item] = (await s.review(s.signedIn)).items
  expect(item).toEqual({ id: expect.any(String), kind: 'finance.statement-conflict' })
  expect(await (await s.decide(s.signedIn, item!.id, 'place')).json()).toEqual({ outcome: 'merged' })
  expect(onDates(await s.holdings(s.signedIn))).toEqual(Array(6).fill('2026-10-31'))
  expect(await finance.selectFrom('balance_snapshot').select('id').where('id', 'like', 'made-up-snapshot-%').orderBy('id').execute()).toEqual([{ id: 'made-up-snapshot-1' }, { id: 'made-up-snapshot-2' }])
})

test('a CAS with no folios makes no mutual fund Account; a later one with none left records the Account empty that day (#56 review finding 8)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(noFunds))
  await s.read()
  expect((await s.accounts(s.signedIn)).accounts.map((account) => account.name)).toEqual(['EXAMPLE BROKING LIMITED demat'])
  await s.upload(s.signedIn, await madeUpPdf(withoutTransactions(reissued).map((page) => page.map((item) => ({ ...item, text: item.text.replace(/31-10-2026/g, '30-09-2026').replace('to 31-Oct-2026', 'to 30-Sep-2026').replace('01-Oct-2026', '01-Sep-2026') })))))
  await s.upload(s.signedIn, await madeUpPdf(novemberNoFunds))
  await s.read()
  const funds = (await s.accounts(s.signedIn)).accounts.find((account) => account.name === 'Mutual funds')!
  expect(funds.balanceMinor).toBe(0)
  expect((await s.holdings(s.signedIn)).groups.flatMap((group) => group.holdings).filter((holding) => holding.account === 'Mutual funds')).toEqual([])
})

test('each Holding keeps its own statement\'s label: another Member\'s CAS never names it (#56 review finding 2)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  await s.read()
  const ravis = changed(/^1200000000000002$/, '1200000000000003').map((page) => page.map((item) => ({ ...item, text: item.text.replace('ASHA EXAMPLE', 'RAVI EXAMPLE').replace('AB00000001', 'AB00000003').replace('MADE-UP INDUSTRIES', 'MADE-UP INDUSTRIES LTD') })))
  await s.upload(s.asRavi, await madeUpPdf(ravis), true)
  await s.read()
  expect((await s.holdings(s.signedIn)).groups[0]!.holdings.map((holding) => holding.name)).toContain('MADE-UP INDUSTRIES LIMITED')
  expect((await s.holdings(s.asRavi)).groups[0]!.holdings.map((holding) => holding.name)).toContain('MADE-UP INDUSTRIES LTD LIMITED')
})

test('a Document whose file is gone does not stop the others being read (#56 review finding 11)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf('Made-up note whose file goes missing'))
  const lost = await s.db.selectFrom('document').select('hash').executeTakeFirstOrThrow()
  rmSync(join(s.dataDir, 'documents', lost.hash.slice(0, 2), lost.hash))
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  await s.read()
  expect(onDates(await s.holdings(s.signedIn))).toEqual(Array(6).fill('2026-10-31'))
  expect(await s.captures()).toEqual(['new', 'merged'])
})

test('placing a Private CAS is consent for the Accounts it was asked about: if it would go on another by then, its Owner is asked again (final review, privacy 4)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  await s.read()
  await s.upload(s.signedIn, await madeUpPdf(november), true)
  await s.read()
  const [item] = (await s.review(s.signedIn)).items
  // Meanwhile the demat account's BO id comes to name another of Asha's Accounts, which Ravi sees too.
  const me: { member: { personId: string } } = await (await s.app.request('/api/me', s.signedIn())).json()
  const added: { id: string } = await (await s.app.request('/api/finance/accounts', s.signedIn({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Made-up other demat', kind: 'investment', ownerId: me.member.personId, currency: 'INR' }) }))).json()
  await s.db.withTables<Pick<FinanceTables, 'account_identifier'>>().updateTable('account_identifier').set({ account_id: added.id }).where('type', '=', 'demat').execute()
  expect(await (await s.decide(s.signedIn, item!.id, 'place')).json()).toEqual({ outcome: 'review' })
  expect(onDates(await s.holdings(s.asRavi))).toEqual(Array(6).fill('2026-10-31'))
  expect((await s.review(s.signedIn)).items).toEqual([{ id: expect.any(String), kind: 'finance.statement-private' }])
})

test('a statement whose file could not be read for a while is read on a later run once it can be, not set aside until a restart (health 3)', async () => {
  const s = await start()
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  const { hash } = await s.db.selectFrom('document').select('hash').executeTakeFirstOrThrow()
  const file = join(s.dataDir, 'documents', hash.slice(0, 2), hash)
  const away = `${file}.away`
  renameSync(file, away)
  await s.read()
  expect(await s.captures()).toEqual(['new'])
  renameSync(away, file)
  await s.read()
  expect(await s.captures()).toEqual(['merged'])
})

test('a run reads a few statements per Member, then lets queued work run before it goes on with the rest (health 2)', async () => {
  const s = await start()
  for (let i = 0; i < 7; i++) await s.upload(s.signedIn, await madeUpPdf(`Made-up note ${i} no reader knows`))
  await s.upload(s.signedIn, await madeUpPdf(cdslCasPages))
  // Work queued behind the run, such as another inbox's fetch, sees how far it got.
  let seen: string[] = []
  s.jobs.define('made-up-queued-work', async () => {
    seen = await s.captures()
  })
  await s.jobs.enqueue('statements', {})
  await s.jobs.enqueue('made-up-queued-work', {})
  await s.jobs.tick()
  expect(seen).toEqual(Array(8).fill('new'))
  expect(await s.captures()).toEqual([...Array(7).fill('new'), 'merged'])
})
