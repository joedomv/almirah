import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { madeUpPdf } from '../../core/documents/made-up-pdf.ts'
import { fakeModel, jsonInit, startWithAlerts } from '../../test-support.ts'
import { madeUpHdfcStatement } from './statements/hdfc-savings.ts'
import { iciciOverdraft, madeUpIciciOverdraft } from './statements/icici-overdraft.ts'

// Overdraft loans (TXN-32 to TXN-38): read from their monthly statement, owed as debt, "available to withdraw" shown, and
// interest as spending.

type As = Awaited<ReturnType<typeof startWithAlerts>>['signedIn']
type Overdraft = { limitMinor: number; limitOn: string; owedMinor: number; availableMinor: number; rateBp: number | null; interestMinor: number | null; interestSavedMinor: number | null }
type Account = { id: string; kind: string; balanceMinor: number | null; balanceOn: string | null; overdraft: Overdraft | null }

const [november, december] = iciciOverdraft.fixtures

async function start(options: Parameters<typeof startWithAlerts>[0] = {}) {
  const s = await startWithAlerts(options)
  /** Asha (unless named) uploads a PDF, and the jobs run until nothing is due: statements are read every five minutes. */
  const uploads = async (pages: Parameters<typeof madeUpPdf>[0], as: As = s.signedIn, isPrivate = false) => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(await madeUpPdf(pages))], 'statement.pdf', { type: 'application/pdf' }))
    form.set('private', String(isPrivate))
    const res = await s.app.request('/api/documents', as({ method: 'POST', body: form }))
    expect(res.status).toBe(201)
    s.clock.now += 5 * 60_000
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  /** Asha confirms her one proposed Account, of this kind, as an open one of hers. */
  const confirm = async (kind = 'overdraft_loan', ownerId: string | null = s.ashaPerson) => {
    const { proposed } = await s.get<{ proposed: { id: string; kind: string }[] }>('/api/finance/accounts/proposed')
    expect(proposed).toMatchObject([{ kind }])
    const res = await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(jsonInit('POST', { name: `Made-up ${kind}`, ownerId, private: false })))
    expect(res.status).toBe(200)
    return proposed[0]!.id
  }
  const account = async (id: string, as: As = s.signedIn) => (await s.get<{ accounts: Account[] }>('/api/finance/accounts', as)).accounts.find((a) => a.id === id)!
  return { ...s, uploads, confirm, account }
}

test('an Overdraft loan statement keeps what is owed as the balance and its summary on the Account: the limit, the rate, the interest and the interest saved, and "available to withdraw" is the limit less what is owed (TXN-33, TXN-36, TXN-38, acceptance 14)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  const id = await s.confirm()
  expect(await s.account(id)).toMatchObject({
    kind: 'overdraft_loan',
    balanceMinor: 1_911_111_11,
    balanceOn: '2026-12-02',
    overdraft: { limitMinor: 2_534_567_89, limitOn: '2026-12-02', owedMinor: 1_911_111_11, availableMinor: 623_456_78, rateBp: 850, interestMinor: 13_273_97, interestSavedMinor: 2_873_42 },
  })
})

type Spending = { totalMinor: number; groups: { name: string; amountMinor: number }[] }

test('each interest entry on an Overdraft loan is spending under "Loan EMIs & interest", and its collection paid in is no refund of it; money paid in is no spending (TXN-34, TXN-35, acceptance 13)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  await s.confirm()
  // November's statement charges October's interest on 2 November and November's on 2 December, each collected the same day.
  const inNovember = await s.get<Spending>('/api/finance/spending?month=2026-11&by=category')
  expect(inNovember).toMatchObject({ totalMinor: 15_321_09, groups: [{ name: 'Money & Taxes › Loan EMIs & interest', amountMinor: 15_321_09 }] })
  const inDecember = await s.get<Spending>('/api/finance/spending?month=2026-12&by=category')
  expect(inDecember).toMatchObject({ totalMinor: 13_273_97, groups: [{ name: 'Money & Taxes › Loan EMIs & interest', amountMinor: 13_273_97 }] })
})

test('the savings account\'s interest collection, naming the Overdraft loan\'s account number, pairs with the collection paid into the loan as a Transfer, so the interest counts once (TXN-18, TXN-34)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  await s.confirm()
  await s.uploads(madeUpHdfcStatement('50100000009914', '01/11/2026', '30/11/2026', 123_456_78, [{ date: '02/11/2026', narration: ['000000007702:Int.Coll:01-10-2026 to 31-10-2026'], minor: 15_321_09, out: true }], 10))
  await s.confirm('savings')
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.map((item) => item.kind)).not.toContain('finance.transfer')
  expect(await s.get<Spending>('/api/finance/spending?month=2026-11')).toMatchObject({ totalMinor: 15_321_09 })
})

type NetWorth = { totals: { currency: string; amountMinor: number }[] }

test('an other asset given a value dated three months ago adds it to net worth on every day since, until a later value replaces it; a value dated earlier changes only the days from its own (TXN-39, acceptance 16, HLD-32)', async () => {
  const s = await start()
  const added = await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up gold', kind: 'other_asset', ownerId: s.ashaPerson, currency: 'INR' })))
  const { id }: { id: string } = await added.json()
  const values = (body: unknown) => s.app.request(`/api/finance/accounts/${id}/snapshots`, s.signedIn(jsonInit('POST', body)))
  const on = async (day: string) => (await s.get<NetWorth>(`/api/finance/net-worth?on=${day}`)).totals.find((t) => t.currency === 'INR')?.amountMinor ?? 0
  // Today is 6 December 2026.
  expect((await values({ onDate: '2026-09-06', amountMinor: 1_023_456_78 })).status).toBe(201)
  expect(await on('2026-09-05')).toBe(0)
  for (const day of ['2026-09-06', '2026-10-15', '2026-12-06']) expect(await on(day)).toBe(1_023_456_78)
  expect((await s.get<NetWorth>('/api/finance/net-worth')).totals).toEqual([{ currency: 'INR', amountMinor: 1_023_456_78 }])
  expect((await values({ onDate: '2026-11-01', amountMinor: 1_234_567_89 })).status).toBe(201)
  expect(await on('2026-10-31')).toBe(1_023_456_78)
  expect(await on('2026-11-01')).toBe(1_234_567_89)
  expect((await values({ onDate: '2026-08-01', amountMinor: 812_345_67 })).status).toBe(201)
  expect([await on('2026-08-01'), await on('2026-09-05'), await on('2026-09-06'), await on('2026-12-06')]).toEqual([812_345_67, 812_345_67, 1_023_456_78, 1_234_567_89])
  // The Account shows its newest value.
  expect(await s.account(id)).toMatchObject({ balanceMinor: 1_234_567_89, balanceOn: '2026-11-01' })
})

test('a value is refused for a day after today, a day that does not exist, or an amount that is not whole minor units; an Account the Member cannot see is no Account (TXN-39)', async () => {
  const s = await start()
  const added = await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up crypto', kind: 'other_asset', ownerId: s.ashaPerson, currency: 'INR' })))
  const { id }: { id: string } = await added.json()
  const values = (body: unknown, accountId = id) => s.app.request(`/api/finance/accounts/${accountId}/snapshots`, s.signedIn(jsonInit('POST', body)))
  for (const body of [{ onDate: '2026-12-07', amountMinor: 1 }, { onDate: '2026-02-30', amountMinor: 1 }, { onDate: '2026-12-01', amountMinor: 1.5 }, { onDate: '2026-12-01' }, []]) expect((await values(body)).status).toBe(400)
  expect((await values({ onDate: '2026-12-01', amountMinor: 1 }, 'no-such-account')).status).toBe(404)
})

test('a Private statement for the Almirah\'s joint Overdraft loan waits for its Owner, places nothing anyone else sees, and with "always for this Account" the next one goes on by itself (TXN-25, ADR 0003)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  // In two names, so the Almirah's, and never Private.
  const id = await s.confirm('overdraft_loan', null)
  s.clock.now = Date.parse('2027-01-10T10:00:00Z')
  // Emailed statements are Private: this one is held for Asha, and Ravi still sees November's limit only.
  await s.uploads(december!.pages, s.signedIn, true)
  const items = (await s.get<{ items: { id: string; kind: string }[] }>('/api/review')).items.filter((item) => item.kind === 'finance.statement-private')
  expect(items).toHaveLength(1)
  expect(await s.account(id, s.asRavi)).toMatchObject({ overdraft: { limitOn: '2026-12-02' } })
  expect((await s.get<{ items: { kind: string }[] }>('/api/review', s.asRavi)).items.filter((item) => item.kind.startsWith('finance.statement'))).toEqual([])
  expect((await s.app.request(`/api/finance/statements/review/${items[0]!.id}`, s.signedIn(jsonInit('POST', { choice: 'place', always: true })))).status).toBe(200)
  expect(await s.account(id, s.asRavi)).toMatchObject({ balanceOn: '2027-01-02', overdraft: { limitOn: '2027-01-02', interestMinor: 13_456_20 } })
  // December's statement repeats November's last interest pair: still one Transaction for each leg.
  const listed = (await s.get<{ transactions: { date: string; direction: string }[] }>(`/api/finance/transactions?accountId=${id}`, s.asRavi)).transactions
  expect(listed.filter((t) => t.date === '2026-12-02').map((t) => t.direction).sort()).toEqual(['credit', 'debit'])
  // The next month's, Private too, goes on by itself: the limit stepped down.
  s.clock.now = Date.parse('2027-02-10T10:00:00Z')
  const interest = '000000007702:Transfer Int.Coll:01-01-2027 to 31-0'
  await s.uploads(
    madeUpIciciOverdraft({ account: '000000007702', asOn: '02/02/2027', sanctionMinor: 3_123_456_78, limitMinor: 2_456_789_01, surplusMinor: 623_456_78, rate: '8.50', interestMinor: 12_987_01, savedMinor: 4_331_51, rows: [{ valueDate: '01-02-2027', date: '02-02-2027', remarks: interest, minor: 12_987_01, out: true }, { valueDate: '01-02-2027', date: '02-02-2027', remarks: interest, minor: 12_987_01, out: false }] }),
    s.signedIn,
    true,
  )
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.filter((item) => item.kind === 'finance.statement-private')).toEqual([])
  expect(await s.account(id, s.asRavi)).toMatchObject({ overdraft: { limitMinor: 2_456_789_01, limitOn: '2027-02-02', owedMinor: 1_833_332_23, availableMinor: 623_456_78 } })
})

test('a Member sets an Overdraft loan\'s limit by hand beside what is owed, and "available to withdraw" follows; a limit for any other kind of Account is refused (TXN-36, acceptance 14)', async () => {
  const s = await start()
  const add = async (kind: string) => {
    const added: { id: string } = await (await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: `Made-up ${kind}`, kind, ownerId: s.ashaPerson, currency: 'INR' })))).json()
    return added.id
  }
  const overdraft = await add('overdraft_loan')
  const values = (id: string, body: unknown) => s.app.request(`/api/finance/accounts/${id}/snapshots`, s.signedIn(jsonInit('POST', body)))
  expect((await values(overdraft, { onDate: '2026-11-01', amountMinor: 1_523_456_78, limitMinor: 2_045_678_90 })).status).toBe(201)
  expect(await s.account(overdraft)).toMatchObject({ balanceMinor: 1_523_456_78, overdraft: { limitMinor: 2_045_678_90, limitOn: '2026-11-01', owedMinor: 1_523_456_78, availableMinor: 522_222_12, rateBp: null } })
  // The lender lowers the limit; what is owed stays.
  expect((await values(overdraft, { onDate: '2026-12-01', amountMinor: 1_523_456_78, limitMinor: 1_934_567_89 })).status).toBe(201)
  expect(await s.account(overdraft)).toMatchObject({ overdraft: { limitMinor: 1_934_567_89, availableMinor: 411_111_11 } })
  // "Available to withdraw" never counts in net worth: only what is owed does, as debt.
  expect((await s.get<NetWorth>('/api/finance/net-worth')).totals).toEqual([{ currency: 'INR', amountMinor: -1_523_456_78 }])
  expect((await values(await add('other_asset'), { onDate: '2026-12-01', amountMinor: 1, limitMinor: 2 })).status).toBe(400)
  expect((await values(overdraft, { onDate: '2026-12-01', amountMinor: 1, limitMinor: 1.5 })).status).toBe(400)
})

/** A made-up statement of the Overdraft loan ending 7702 as on `asOn` (`dd/mm/yyyy`), its limit ₹25,34,567.89. */
const loan = (asOn: string, surplusMinor: number, rows: { date: string; remarks: string; minor: number; out: boolean }[]) =>
  madeUpIciciOverdraft({ account: '000000007702', asOn, sanctionMinor: 3_123_456_78, limitMinor: 2_534_567_89, surplusMinor, rate: '8.50', interestMinor: rows.find((row) => row.date === asOn.split('/').join('-') && row.remarks.includes('Int.Coll'))?.minor ?? 0, savedMinor: 0, rows: rows.map((row) => ({ ...row, valueDate: row.date })) })
/** A made-up savings statement of the account ending 9914. */
const savings = (from: string, to: string, opening: number, rows: Parameters<typeof madeUpHdfcStatement>[4]) => madeUpHdfcStatement('50100000009914', from, to, opening, rows, 10)
const interest = (period: string) => `000000007702:Transfer Int.Coll:${period}`
type Listed = { id: string; date: string; amountMinor: number; direction: string; transfer: { id: string; otherId: string | null; toAccountId: string } | null }

test('a payment a Member marked as a Transfer to the Overdraft loan ahead of its statement takes the statement\'s row as its other side, leaving one Transfer (TXN-37, acceptance 15)', async () => {
  const s = await start()
  s.clock.now = Date.parse('2027-01-10T10:00:00Z')
  await s.uploads(loan('02/11/2026', 0, []))
  const loanId = await s.confirm()
  await s.uploads(savings('01/11/2026', '30/11/2026', 1_023_456_78, [{ date: '10/11/2026', narration: ['NEFT-MADE-UP TRANSFER'], minor: 512_345_67, out: true }]))
  const savingsId = await s.confirm('savings')
  const transactions = async (accountId: string) => (await s.get<{ transactions: Listed[] }>(`/api/finance/transactions?accountId=${accountId}`)).transactions
  const [paid] = await transactions(savingsId)
  const marked = await s.app.request('/api/finance/transfers', s.signedIn(jsonInit('POST', { debitId: paid!.id, accountId: loanId })))
  expect(marked.status).toBe(201)
  const { id: transferId }: { id: string } = await marked.json()
  await s.uploads(loan('02/12/2026', 512_345_67, [{ date: '10-11-2026', remarks: 'INF/INFT/041100000078/Self', minor: 512_345_67, out: false }]))
  const [paidIn] = await transactions(loanId)
  expect(paidIn).toMatchObject({ direction: 'credit', amountMinor: 512_345_67, transfer: { id: transferId, otherId: paid!.id } })
  expect((await transactions(savingsId))[0]).toMatchObject({ transfer: { id: transferId, otherId: paidIn!.id, toAccountId: loanId } })
})

test('paying a sum into an Overdraft loan and drawing it out a month later leaves spending unchanged in both months, and net worth changes only by the interest charged (TXN-34, acceptance 12)', async () => {
  const s = await start()
  s.clock.now = Date.parse('2027-01-10T10:00:00Z')
  await s.uploads(loan('02/11/2026', 0, []))
  const loanId = await s.confirm()
  await s.uploads(savings('01/11/2026', '30/11/2026', 1_023_456_78, [{ date: '10/11/2026', narration: ['NEFT-MADE-UP TRANSFER'], minor: 512_345_67, out: true }]))
  const savingsId = await s.confirm('savings')
  await s.uploads(loan('02/12/2026', 512_345_67, [
    { date: '10-11-2026', remarks: 'INF/INFT/041100000078/Self', minor: 512_345_67, out: false },
    { date: '02-12-2026', remarks: interest('01-11-2026 to 30-1'), minor: 14_123_45, out: true },
    { date: '02-12-2026', remarks: interest('01-11-2026 to 30-1'), minor: 14_123_45, out: false },
  ]))
  await s.uploads(savings('01/12/2026', '31/12/2026', 511_111_11, [
    { date: '02/12/2026', narration: ['000000007702:Int.Coll:01-11-2026 to 30-11-2026'], minor: 14_123_45, out: true },
    { date: '10/12/2026', narration: ['NEFT-MADE-UP TRANSFER BACK'], minor: 512_345_67, out: false },
  ]))
  await s.uploads(loan('02/01/2027', 0, [{ date: '10-12-2026', remarks: 'INF/INFT/041100000079/Self', minor: 512_345_67, out: true }]))
  // Nothing corroborates the two moves by itself: each waits in Transfer Review, offering the other side, and neither month
  // counts either move as spending meanwhile.
  const asked = (await s.get<{ items: { id: string; kind: string }[] }>('/api/review')).items.filter((item) => item.kind === 'finance.transfer')
  expect(asked).toHaveLength(2)
  for (const item of asked) expect((await s.get<{ candidates: { amountMinor: number }[] }>(`/api/finance/review/${item.id}`)).candidates).toEqual([expect.objectContaining({ amountMinor: 512_345_67 })])
  expect(await s.get<Spending>('/api/finance/spending?month=2026-11')).toMatchObject({ totalMinor: 0 })
  expect(await s.get<Spending>('/api/finance/spending?month=2026-12')).toMatchObject({ totalMinor: 14_123_45 })
  // Asha says each is a Transfer.
  const transactions = async (accountId: string) => (await s.get<{ transactions: Listed[] }>(`/api/finance/transactions?accountId=${accountId}`)).transactions
  const moves = [...(await transactions(savingsId)), ...(await transactions(loanId))].filter((t) => t.amountMinor === 512_345_67)
  for (const month of ['2026-11', '2026-12']) {
    const [debit, credit] = [moves.find((t) => t.date.startsWith(month) && t.direction === 'debit')!, moves.find((t) => t.date.startsWith(month) && t.direction === 'credit')!]
    expect((await s.app.request('/api/finance/transfers', s.signedIn(jsonInit('POST', { debitId: debit.id, creditId: credit.id })))).status).toBe(201)
  }
  expect(await s.get<Spending>('/api/finance/spending?month=2026-11')).toMatchObject({ totalMinor: 0 })
  expect(await s.get<Spending>('/api/finance/spending?month=2026-12')).toMatchObject({ totalMinor: 14_123_45 })
  const worth = async (day: string) => (await s.get<NetWorth>(`/api/finance/net-worth?on=${day}`)).totals[0]!.amountMinor
  // Owed ₹20,22,222.22 with ₹5,11,111.11 in savings after paying in; owed ₹25,34,567.89 with ₹10,09,333.33 (₹5,11,111.11 back, less the interest) after drawing it out.
  expect(await worth('2026-11-30')).toBe(-1_511_111_11)
  expect(await worth('2026-12-31')).toBe(-1_511_111_11 - 14_123_45)
})

test('the bank\'s statement email, from either of its addresses, is set aside with no model asked; its PDF, locked with the account number, is read once Asha gives that password (TXN-37, CAP-21, CAP-31)', async () => {
  const model = fakeModel({ verdict: 'read', extraction: {} })
  const s = await start({ model })
  // The real statement is AES-128 encrypted, its password the 12-digit account number.
  const bytes = await madeUpPdf(november!.pages, { password: '000000007702', cipher: 'AES-128' })
  for (const [n, from] of ['mortgageservice@icicibank.com', 'mortgageservice@icici.bank.in'].entries()) {
    s.google.deliver('asha@example.test', {
      from,
      // As ICICI masks it, with a made-up account ending and day.
      subject: `ICICI Bank Money Saver Account XXXXXXXX7702 Statement as on 0${n + 1}/12/2026`,
      text: 'Dear Customer, your Money Saver account statement is attached. Made-up covering note.',
      attachments: [{ name: 'statement.pdf', type: 'application/pdf', bytes }],
      date: s.clock.now - 60_000,
    })
  }
  s.clock.now += 5 * 60_000
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  await s.hourly()
  expect(model.prompts).toEqual([])
  expect(await s.db.selectFrom('capture').select('status').where('kind', '=', 'unmatched').execute()).toEqual([{ status: 'ignored' }, { status: 'ignored' }])
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.map((item) => item.kind)).toEqual(['document.needs-password'])
  expect((await s.app.request('/api/documents/passwords', s.signedIn(jsonInit('POST', { password: '000000007702' })))).status).toBe(200)
  s.clock.now += 5 * 60_000
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  const { proposed } = await s.get<{ proposed: { name: string; kind: string; transactions: number }[] }>('/api/finance/accounts/proposed')
  expect(proposed).toEqual([expect.objectContaining({ name: 'ICICI Bank ending 7702', kind: 'overdraft_loan', transactions: 5 })])
})

test('a debit whose words only end a long number in the loan\'s four digits is no interest collection: it is not paired by itself, waits in Transfer Review, and stays out of spending until decided (TXN-18, review finding 5)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  await s.confirm()
  // A merchant's order number that happens to end in 7702, for the same amount as October's interest collection.
  await s.uploads(madeUpHdfcStatement('50100000009914', '01/11/2026', '30/11/2026', 123_456_78, [{ date: '02/11/2026', narration: [`${'1234' + '56787702'}:MADE-UP ORDER`], minor: 15_321_09, out: true }], 10))
  await s.confirm('savings')
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.map((item) => item.kind)).toContain('finance.transfer')
  expect(await s.get<Spending>('/api/finance/spending?month=2026-11')).toMatchObject({ totalMinor: 15_321_09 })
})

test('a withdrawal from an Overdraft loan that is no interest and has no other side yet waits in Transfer Review and is not spending until decided (TXN-34, review finding 7)', async () => {
  const s = await start()
  s.clock.now = Date.parse('2027-01-10T10:00:00Z')
  await s.uploads(loan('02/12/2026', 512_345_67, []))
  await s.confirm()
  await s.uploads(loan('02/01/2027', 0, [{ date: '10-12-2026', remarks: 'INF/INFT/041100000079/Self', minor: 512_345_67, out: true }]))
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.map((item) => item.kind)).toContain('finance.transfer')
  expect(await s.get<Spending>('/api/finance/spending?month=2026-12')).toMatchObject({ totalMinor: 0 })
})

test('a Transfer marked ahead takes no row by itself when two rows of the statement could be its other side: both wait in Transfer Review (TXN-37, review finding 6)', async () => {
  const s = await start()
  s.clock.now = Date.parse('2027-01-10T10:00:00Z')
  await s.uploads(loan('02/11/2026', 0, []))
  const loanId = await s.confirm()
  await s.uploads(savings('01/11/2026', '30/11/2026', 1_023_456_78, [{ date: '20/11/2026', narration: ['NEFT-MADE-UP TOP UP'], minor: 13_273_97, out: true }]))
  const savingsId = await s.confirm('savings')
  const transactions = async (accountId: string) => (await s.get<{ transactions: Listed[] }>(`/api/finance/transactions?accountId=${accountId}`)).transactions
  const [paid] = await transactions(savingsId)
  expect((await s.app.request('/api/finance/transfers', s.signedIn(jsonInit('POST', { debitId: paid!.id, accountId: loanId })))).status).toBe(201)
  // The interest collection comes first in the statement, the top-up after it, both of the marked amount.
  await s.uploads(loan('02/12/2026', 13_273_97, [
    { date: '20-11-2026', remarks: interest('01-10-2026 to 31-1'), minor: 13_273_97, out: true },
    { date: '20-11-2026', remarks: interest('01-10-2026 to 31-1'), minor: 13_273_97, out: false },
    { date: '20-11-2026', remarks: 'INF/INFT/041100000080/Self', minor: 13_273_97, out: false },
  ]))
  expect((await transactions(savingsId))[0]).toMatchObject({ transfer: { otherId: null, toAccountId: loanId } })
  expect((await transactions(loanId)).filter((t) => t.direction === 'credit').map((t) => t.transfer)).toEqual([null, null])
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.filter((item) => item.kind === 'finance.transfer')).toHaveLength(2)
})

test('a fee charged on an Overdraft loan and reversed by the bank is a refund of it; only the interest collection never is (TXN-22, TXN-35, review finding 11)', async () => {
  const s = await start()
  s.clock.now = Date.parse('2027-01-10T10:00:00Z')
  await s.uploads(loan('02/11/2026', 0, []))
  await s.confirm()
  await s.uploads(loan('02/12/2026', 0, [{ date: '10-11-2026', remarks: 'MADE-UP PROCESSING FEE', minor: 1_234_56, out: true }]))
  // A fee is no interest, so the Member is asked whether it is a Transfer, and says it is not.
  const [asked] = (await s.get<{ items: { id: string; kind: string }[] }>('/api/review')).items.filter((item) => item.kind === 'finance.transfer')
  expect((await s.app.request(`/api/finance/review/${asked!.id}`, s.signedIn(jsonInit('POST', { transactionId: null })))).status).toBe(200)
  expect(await s.get<Spending>('/api/finance/spending?month=2026-11')).toMatchObject({ totalMinor: 1_234_56 })
  await s.uploads(loan('02/01/2027', 0, [
    { date: '10-11-2026', remarks: 'MADE-UP PROCESSING FEE', minor: 1_234_56, out: true },
    { date: '15-12-2026', remarks: 'MADE-UP PROCESSING FEE', minor: 1_234_56, out: false },
  ]))
  expect(await s.get<Spending>('/api/finance/spending?month=2026-12')).toMatchObject({ totalMinor: -1_234_56 })
})

test('a refund of a payment still waiting on "Is this a Transfer?" waits with it, out of spending (TXN-18, TXN-22)', async () => {
  const s = await start()
  s.clock.now = Date.parse('2027-01-10T10:00:00Z')
  await s.uploads(loan('02/11/2026', 0, []))
  await s.confirm()
  await s.uploads(loan('02/12/2026', 0, [
    { date: '10-11-2026', remarks: 'MADE-UP PROCESSING FEE', minor: 1_234_56, out: true },
    { date: '15-11-2026', remarks: 'MADE-UP PROCESSING FEE', minor: 1_234_56, out: false },
  ]))
  expect(await s.get<Spending>('/api/finance/spending?month=2026-11')).toMatchObject({ totalMinor: 0 })
})

test('an other asset\'s value below zero is refused, and so is an Overdraft loan\'s limit and owed whose surplus could not be kept exactly (TXN-36, TXN-39, review finding 12)', async () => {
  const s = await start()
  const add = async (kind: string) => {
    const added: { id: string } = await (await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: `Made-up ${kind}`, kind, ownerId: s.ashaPerson, currency: 'INR' })))).json()
    return added.id
  }
  const values = (id: string, body: unknown) => s.app.request(`/api/finance/accounts/${id}/snapshots`, s.signedIn(jsonInit('POST', body)))
  expect((await values(await add('other_asset'), { onDate: '2026-12-01', amountMinor: -1 })).status).toBe(400)
  expect((await values(await add('overdraft_loan'), { onDate: '2026-12-01', amountMinor: -1, limitMinor: Number.MAX_SAFE_INTEGER })).status).toBe(400)
})

test('a limit a Member sets after a statement keeps the statement\'s rate, interest and interest saved on show (TXN-36, TXN-38, review finding 14)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  const id = await s.confirm()
  expect((await s.app.request(`/api/finance/accounts/${id}/snapshots`, s.signedIn(jsonInit('POST', { onDate: '2026-12-05', amountMinor: 1_911_111_11, limitMinor: 2_523_456_78 })))).status).toBe(201)
  expect(await s.account(id)).toMatchObject({ overdraft: { limitMinor: 2_523_456_78, limitOn: '2026-12-05', availableMinor: 612_345_67, rateBp: 850, interestMinor: 13_273_97, interestSavedMinor: 2_873_42 } })
})

test('an Overdraft loan statement\'s proposal is never attached to an Account of another kind or currency, and nothing moves (TXN-8, review finding 9)', async () => {
  const s = await start()
  const add = async (kind: string, currency: string) => {
    const added: { id: string } = await (await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: `Made-up ${kind} ${currency}`, kind, ownerId: s.ashaPerson, currency })))).json()
    return added.id
  }
  const [savings, dollars] = [await add('savings', 'INR'), await add('overdraft_loan', 'USD')]
  await s.uploads(november!.pages)
  const { proposed } = await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')
  for (const accountId of [savings, dollars]) {
    expect((await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(jsonInit('POST', { accountId })))).status).toBe(400)
    expect(await s.account(accountId)).toMatchObject({ balanceMinor: null, overdraft: null })
  }
})

test('an Overdraft loan statement naming an Account of another kind is not placed on it but said to its Owner (TXN-27, review finding 9)', async () => {
  const s = await start()
  await s.uploads(november!.pages)
  const { proposed } = await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')
  // Confirmed by mistake as a savings account: the next statement must not put a debt's balance on it.
  expect((await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(jsonInit('POST', { name: 'Made-up savings', ownerId: s.ashaPerson, private: false, kind: 'savings' })))).status).toBe(200)
  s.clock.now = Date.parse('2027-01-10T10:00:00Z')
  await s.uploads(december!.pages)
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.map((item) => item.kind)).toContain('finance.statement-unread')
  expect(await s.account(proposed[0]!.id)).toMatchObject({ balanceOn: '2026-12-02' })
})

test('a Member moves a value they entered to another day, or deletes it, and the days it covered follow; a statement\'s balance is not theirs to change (TXN-39, HLD-32, review finding 13)', async () => {
  const s = await start()
  const added: { id: string } = await (await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up gold', kind: 'other_asset', ownerId: s.ashaPerson, currency: 'INR' })))).json()
  const id = added.id
  const on = async (day: string) => (await s.get<NetWorth>(`/api/finance/net-worth?on=${day}`)).totals.find((t) => t.currency === 'INR')?.amountMinor ?? 0
  const made = await s.app.request(`/api/finance/accounts/${id}/snapshots`, s.signedIn(jsonInit('POST', { onDate: '2026-09-06', amountMinor: 1_023_456_78 })))
  const { id: snapshot }: { id: string } = await made.json()
  // It was meant for December.
  expect((await s.app.request(`/api/finance/accounts/${id}/snapshots/${snapshot}`, s.signedIn(jsonInit('PATCH', { onDate: '2026-12-01', amountMinor: 1_034_567_89 })))).status).toBe(200)
  expect([await on('2026-10-15'), await on('2026-12-01')]).toEqual([0, 1_034_567_89])
  expect((await s.app.request(`/api/finance/accounts/${id}/snapshots/${snapshot}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect(await on('2026-12-06')).toBe(0)
  expect((await s.app.request(`/api/finance/accounts/${id}/snapshots/${snapshot}`, s.signedIn({ method: 'DELETE' }))).status).toBe(404)
  // A statement's closing balance stays as the statement gave it.
  await s.uploads(november!.pages)
  const loanId = await s.confirm()
  const finance: Kysely<any> = s.db // Finance's tables are not in the core's type
  const [stated]: { id: string }[] = await finance.selectFrom('balance_snapshot').select('id').where('account_id', '=', loanId).execute()
  expect((await s.app.request(`/api/finance/accounts/${loanId}/snapshots/${stated!.id}`, s.signedIn(jsonInit('PATCH', { amountMinor: 1 })))).status).toBe(409)
})

test('an Overdraft loan\'s limit entered by hand moves and goes with the value it was entered with (TXN-36, review finding 13)', async () => {
  const s = await start()
  const added: { id: string } = await (await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up loan', kind: 'overdraft_loan', ownerId: s.ashaPerson, currency: 'INR' })))).json()
  const made = await s.app.request(`/api/finance/accounts/${added.id}/snapshots`, s.signedIn(jsonInit('POST', { onDate: '2026-11-01', amountMinor: 1_523_456_78, limitMinor: 2_045_678_90 })))
  const { id: snapshot }: { id: string } = await made.json()
  expect((await s.app.request(`/api/finance/accounts/${added.id}/snapshots/${snapshot}`, s.signedIn(jsonInit('PATCH', { onDate: '2026-11-20', limitMinor: 2_034_567_89 })))).status).toBe(200)
  expect(await s.account(added.id)).toMatchObject({ overdraft: { limitMinor: 2_034_567_89, limitOn: '2026-11-20', owedMinor: 1_523_456_78, availableMinor: 511_111_11 } })
  expect((await s.app.request(`/api/finance/accounts/${added.id}/snapshots/${snapshot}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect(await s.account(added.id)).toMatchObject({ balanceMinor: null, overdraft: null })
})

test('a proposal from a Private statement confirmed as shared first asks its Owner to place the statement there, and nothing moves until they do (TXN-8, TXN-25, review finding 3)', async () => {
  const s = await start()
  await s.uploads(november!.pages, s.signedIn, true)
  const { proposed } = await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')
  const confirm = () => s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(jsonInit('POST', { name: 'Made-up joint loan', ownerId: null, private: false })))
  expect((await confirm()).status).toBe(409)
  const items = (await s.get<{ items: { id: string; kind: string }[] }>('/api/review')).items.filter((item) => item.kind === 'finance.statement-private')
  expect(items).toHaveLength(1)
  expect((await s.get<{ accounts: unknown[] }>('/api/finance/accounts', s.asRavi)).accounts).toEqual([])
  expect((await s.get<{ items: unknown[] }>('/api/review', s.asRavi)).items).toEqual([])
  expect((await s.app.request(`/api/finance/statements/review/${items[0]!.id}`, s.signedIn(jsonInit('POST', { choice: 'place' })))).status).toBe(200)
  expect((await confirm()).status).toBe(200)
  expect(await s.account(proposed[0]!.id, s.asRavi)).toMatchObject({ balanceMinor: 1_911_111_11, overdraft: { limitMinor: 2_534_567_89 } })
})

test('a proposal from a Private statement is attached to a shared Account only once its Owner places the statement there; kept Private for themselves, nothing is asked (TXN-8, review finding 3)', async () => {
  const s = await start()
  const added: { id: string } = await (await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up joint loan', kind: 'overdraft_loan', ownerId: null, currency: 'INR' })))).json()
  await s.uploads(november!.pages, s.signedIn, true)
  const { proposed } = await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')
  expect((await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(jsonInit('POST', { accountId: added.id })))).status).toBe(409)
  expect(await s.account(added.id, s.asRavi)).toMatchObject({ balanceMinor: null, overdraft: null })
  // Another of Asha's Private statements, for a loan she keeps Private: confirmed so, nothing is asked.
  await s.uploads(madeUpIciciOverdraft({ account: '000000008803', asOn: '02/12/2026', sanctionMinor: 1_234_567_89, limitMinor: 1_123_456_78, surplusMinor: 12_345_67, rate: '9.10', interestMinor: 0, savedMinor: 0, rows: [] }), s.signedIn, true)
  const { proposed: mine } = await s.get<{ proposed: { id: string; name: string }[] }>('/api/finance/accounts/proposed')
  const own = mine.find((p) => p.name.endsWith('8803'))!
  expect((await s.app.request(`/api/finance/accounts/${own.id}/confirm`, s.signedIn(jsonInit('POST', { name: 'Made-up own loan', ownerId: s.ashaPerson, private: true })))).status).toBe(200)
})
