import type { Core } from '../../core/core.ts'
import { readOne, type StatementTables } from './statements/statements.ts'
import { normalised } from '../../core/sources/hourly.ts'
import { expect, test } from 'vitest'
import type { Placed } from '../../core/core.ts'
import { madeUpPdf } from '../../core/documents/made-up-pdf.ts'
import { fakeModel, jsonInit, startWithAlerts } from '../../test-support.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'
import { idfcAccountCredit } from './parsers/idfc-account-credit.ts'
import { madeUpHdfcStatement } from './statements/hdfc-savings.ts'
import { statementRules } from './statements/index.ts'
import type { FinanceTables } from './schema/tables.ts'

// Bank and card statements (TXN-23 to TXN-28): a Document read by its rule, row by row, into confirmed Transactions, its
// closing balance kept and checked.

type As = Awaited<ReturnType<typeof startWithAlerts>>['signedIn']
type Transaction = { id: string; date: string; amountMinor: number; direction: string; status: string; captures: string[] }

async function start(options: Parameters<typeof startWithAlerts>[0] = {}) {
  const s = await startWithAlerts(options)
  /** Asha (unless named) uploads a PDF, and the jobs run until nothing is due: statements are read every five minutes. */
  const uploads = async (pdf: Uint8Array, as: As = s.signedIn, name = 'statement.pdf', isPrivate = false) => {
    const form = new FormData()
    form.set('file', new File([new Uint8Array(pdf)], name, { type: 'application/pdf' }))
    form.set('private', String(isPrivate))
    const res = await s.app.request('/api/documents', as({ method: 'POST', body: form }))
    expect(res.status).toBe(201)
    s.clock.now += 5 * 60_000
    for (let i = 0; i < 5; i++) await s.jobs.tick()
    const { id }: { id: string } = await res.json()
    return id
  }
  /** Asha confirms her one proposed Account as an open one of hers, or of the Almirah's. */
  const confirm = async (ownerId: string | null = s.ashaPerson) => {
    const { proposed } = await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')
    expect(proposed).toHaveLength(1)
    const res = await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(jsonInit('POST', { name: 'Made-up savings', ownerId, private: false })))
    expect(res.status).toBe(200)
    return proposed[0]!.id
  }
  const transactions = async (accountId: string) => (await s.get<{ transactions: Transaction[] }>(`/api/finance/transactions?accountId=${accountId}`)).transactions
  // "What was this for?" (CAT-13) is asked of any payment to a name not known yet, a statement row's too: left out here.
  const review = async (as: As = s.signedIn) => (await s.get<{ items: { id: string; kind: string }[] }>('/api/review', as)).items.filter((item) => item.kind !== 'finance.payee-question')
  return { ...s, uploads, confirm, transactions, review }
}

const hdfc = (opening: number, rows: Parameters<typeof madeUpHdfcStatement>[4], from = '01/12/2026', to = '31/12/2026') => madeUpPdf(madeUpHdfcStatement('50100000009914', from, to, opening, rows, 10))

test('an uploaded statement for an Account with no alerts loads its rows as confirmed Transactions, each Capture pointing to the Document, and its closing balance as a snapshot (TXN-25, TXN-28)', async () => {
  const s = await start()
  const fixture = statementRules.find((rule) => rule.id === 'hdfc.savings-statement')!.fixtures[0]!
  const documentId = await s.uploads(await madeUpPdf(fixture.pages))
  const accountId = await s.confirm()
  const made = await s.transactions(accountId)
  expect(made.map(({ date, amountMinor, direction, status }) => ({ date, amountMinor, direction, status }))).toEqual(
    fixture.read.rows.map(({ date, amountMinor, direction }) => ({ date, amountMinor, direction, status: 'confirmed' })).sort((a, b) => b.date.localeCompare(a.date)),
  )
  const captures = await s.db.selectFrom('capture').select(['kind', 'document_id', 'produced_by']).where('id', 'in', made.flatMap((t) => t.captures)).execute()
  expect(captures).toHaveLength(4)
  for (const capture of captures) expect(capture).toEqual({ kind: 'finance.statement.hdfc.savings', document_id: documentId, produced_by: 'rule:hdfc.savings-statement' })
  const { accounts } = await s.get<{ accounts: { id: string; balanceMinor: number | null; balanceOn: string | null }[] }>('/api/finance/accounts')
  expect(accounts.find((a) => a.id === accountId)).toMatchObject({ balanceMinor: fixture.read.closingMinor, balanceOn: '2026-11-30' })
  // It added up, so nothing waits in Review.
  expect(await s.review()).toEqual([])
})

test('an alert followed by its statement row is one confirmed Transaction carrying the statement\'s amount and date (acceptance 2, TXN-13)', async () => {
  const s = await start()
  // The alert: ₹200.00 from account ending 9914 on 5 December, reference 100000000001.
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const accountId = await s.confirm()
  const [alerted] = await s.transactions(accountId)
  expect(alerted).toMatchObject({ date: '2026-12-05', amountMinor: 20_000, status: 'provisional' })
  // The statement books it a day later, under the same reference.
  await s.uploads(await hdfc(10_000_00, [{ date: '06/12/2026', narration: ['UPI-RAVI EXAMPLE-ravi@madeup-MADE0000000-', '100000000001-UPI', 'Value Dt 06/12/2026 Ref 100000000001'], minor: 200_00, out: true }]))
  const after = await s.transactions(accountId)
  expect(after).toHaveLength(1)
  expect(after[0]).toMatchObject({ id: alerted!.id, date: '2026-12-06', amountMinor: 20_000, status: 'confirmed' })
  expect(after[0]!.captures).toHaveLength(2)
})

test('a statement row with no reference confirms the one alert it can be, when no other row of the statement could be it (TXN-10, TXN-13)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const accountId = await s.confirm()
  // Two rows of the same amount: neither may claim the alert by itself, so each waits in Review.
  await s.uploads(
    await hdfc(10_000_00, [
      { date: '05/12/2026', narration: ['MADE-UP CHARGE ONE'], minor: 200_00, out: true },
      { date: '06/12/2026', narration: ['MADE-UP CHARGE TWO'], minor: 200_00, out: true },
    ]),
  )
  expect((await s.review()).map((item) => item.kind)).toEqual(['finance.duplicate', 'finance.duplicate'])
  expect(await s.transactions(accountId)).toHaveLength(1)
})

test('a statement row no alert matches, among rows already confirmed, is a Transaction of its own (TXN-28)', async () => {
  const s = await start()
  const rows = [
    { date: '05/12/2026', narration: ['MADE-UP CHARGE'], minor: 200_00, out: true },
    { date: '05/12/2026', narration: ['MADE-UP CHARGE'], minor: 200_00, out: true },
  ]
  await s.uploads(await hdfc(10_000_00, rows))
  const accountId = await s.confirm()
  // Two equal payments on one day are two Transactions, not one suspected duplicate.
  expect((await s.transactions(accountId)).map((t) => t.status)).toEqual(['confirmed', 'confirmed'])
  expect(await s.review()).toEqual([])
})

test('a statement whose closing balance does not follow from the last one and the Transactions since raises "balance doesn\'t add up" with the gap (acceptance 10, TXN-24)', async () => {
  const s = await start()
  await s.uploads(await hdfc(10_000_00, [{ date: '05/11/2026', narration: ['MADE-UP CHARGE'], minor: 1_000_00, out: true }], '01/11/2026', '30/11/2026'), s.signedIn, 'november.pdf')
  const accountId = await s.confirm()
  // November closed at ₹9,000.00; December says it opened at ₹9,250.00: ₹250.00 is not accounted for.
  await s.uploads(await hdfc(9_250_00, [{ date: '10/12/2026', narration: ['MADE-UP SHOP'], minor: 500_00, out: true }]), s.signedIn, 'december.pdf')
  const items = await s.review()
  expect(items.map((item) => item.kind)).toEqual(['finance.balance-gap'])
  const view = await s.get<{ kind: string; statement: unknown }>(`/api/finance/review/${items[0]!.id}`)
  expect(view).toMatchObject({ kind: 'finance.balance-gap', statement: { accountId, accountName: 'Made-up savings', to: '2026-12-31', closingMinor: 875_000, expectedMinor: 850_000, gapMinor: 25_000, currency: 'INR' } })
  // Dismissing it is all there is to do.
  expect((await s.app.request(`/api/review/${items[0]!.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
})

test('a statement that follows on from the last one raises nothing (TXN-24)', async () => {
  const s = await start()
  await s.uploads(await hdfc(10_000_00, [{ date: '05/11/2026', narration: ['MADE-UP CHARGE'], minor: 1_000_00, out: true }], '01/11/2026', '30/11/2026'), s.signedIn, 'november.pdf')
  await s.confirm()
  await s.uploads(await hdfc(9_000_00, [{ date: '10/12/2026', narration: ['MADE-UP SHOP'], minor: 500_00, out: true }]), s.signedIn, 'december.pdf')
  expect(await s.review()).toEqual([])
})

test('a PDF no reader recognises is kept as a Document and left as it is, for a reader added later (TXN-27, #56)', async () => {
  const s = await start()
  await s.uploads(await madeUpPdf('Made-up Bank savings account statement for November 2026'), s.signedIn, 'unknown-bank.pdf')
  await s.uploads(await madeUpPdf('Made-up lab report: haemoglobin 13.5'), s.signedIn, 'lab.pdf')
  expect(await s.review()).toEqual([])
  expect((await s.get<{ documents: unknown[] }>('/api/documents')).documents).toHaveLength(2)
  expect((await s.db.selectFrom('capture').select('status').where('kind', '=', 'document').execute()).map((c) => c.status)).toEqual(['new', 'new'])
})

test('a statement its rule recognises but whose rows do not add up is not loaded, and waits in Review as unreadable (TXN-26, TXN-27)', async () => {
  const s = await start()
  const pages: Placed[][] = madeUpHdfcStatement('50100000009914', '01/12/2026', '31/12/2026', 10_000_00, [{ date: '05/12/2026', narration: ['MADE-UP CHARGE'], minor: 1_000_00, out: true }], 10)
  // A closing balance that the row does not lead to, as a misread row would leave.
  const tampered = pages.map((page) => page.map((word) => (word.text === '9,000.00' && word.y === 308 ? { ...word, text: '9,100.00' } : word)))
  await s.uploads(await madeUpPdf(tampered))
  expect((await s.review()).map((item) => item.kind)).toEqual(['finance.statement-unread'])
  expect((await s.get<{ proposed: unknown[] }>('/api/finance/accounts/proposed')).proposed).toEqual([])
})

test('an alert that states a balance leaves a Balance snapshot (TXN-23)', async () => {
  const s = await start()
  await s.arrives(idfcAccountCredit.fixtures[0])
  const accountId = await s.confirm()
  const { accounts } = await s.get<{ accounts: { id: string; balanceMinor: number | null }[] }>('/api/finance/accounts')
  expect(accounts.find((a) => a.id === accountId)?.balanceMinor).toBe(340_012_075)
})

test('a statement email is known by its sender and subject: its covering note is set aside with no model asked, and its PDF is read (TXN-25, CAP-21)', async () => {
  const model = fakeModel({ verdict: 'read', extraction: {} })
  const s = await start({ model })
  const fixture = statementRules.find((rule) => rule.id === 'icici.savings-statement')!.fixtures[0]!
  // The subject as ICICI masks it, with a made-up account ending and month.
  s.google.deliver('asha@example.test', {
    from: 'estatement@icici.bank.in',
    subject: 'ICICI Bank Statement from October 01, 2026 to October 31, 2026 for XXXXXXXX4321',
    text: 'Dear Customer, your account statement is attached. Made-up covering note.',
    attachments: [{ name: 'statement.pdf', type: 'application/pdf', bytes: await madeUpPdf(fixture.pages) }],
    date: s.clock.now - 60_000,
  })
  s.clock.now += 5 * 60_000
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  await s.hourly()
  expect(model.prompts).toEqual([])
  expect(await s.db.selectFrom('capture').select(['kind', 'status']).where('kind', '=', 'unmatched').execute()).toEqual([{ kind: 'unmatched', status: 'ignored' }])
  const { proposed } = await s.get<{ proposed: { name: string; transactions: number }[] }>('/api/finance/accounts/proposed')
  expect(proposed).toEqual([expect.objectContaining({ name: 'ICICI Bank ending 6789', transactions: 4 })])
})

test('a Private statement for an Account others see is not placed: nothing is written, and its Owner alone is asked whether to place it (TXN-25, review finding 1)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  // The Almirah's Account: Ravi sees it, but not Asha's Private Document.
  const accountId = await s.confirm(null)
  const before = await s.transactions(accountId)
  const statement = await hdfc(10_000_00, [{ date: '09/12/2026', narration: ['MADE-UP PRIVATE SHOP'], minor: 777_00, out: true }])
  await s.uploads(statement, s.signedIn, 'private.pdf', true)
  expect(await s.transactions(accountId)).toEqual(before)
  expect((await s.get<{ transactions: unknown[] }>(`/api/finance/transactions?accountId=${accountId}`, s.asRavi)).transactions).toHaveLength(1)
  const { accounts } = await s.get<{ accounts: { id: string; balanceMinor: number | null }[] }>('/api/finance/accounts', s.asRavi)
  expect(accounts.find((a) => a.id === accountId)?.balanceMinor).toBeNull()
  expect(await s.review(s.asRavi)).toEqual([])
  const items = await s.review()
  expect(items.map((item) => item.kind)).toEqual(['finance.statement-private'])
  expect(await s.get(`/api/finance/review/${items[0]!.id}`)).toMatchObject({ kind: 'finance.statement-private', document: { name: 'private.pdf' }, account: { id: accountId, name: 'Made-up savings' } })
  // She leaves it unread: nothing is written.
  expect((await s.app.request(`/api/review/${items[0]!.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect(await s.review()).toEqual([])
  expect(await s.transactions(accountId)).toEqual(before)
})

test('its Owner may place a Private statement on the shared Account anyway, and then everyone who sees the Account sees its rows (TXN-25, review finding 1)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const accountId = await s.confirm(null)
  await s.uploads(await hdfc(10_000_00, [{ date: '09/12/2026', narration: ['MADE-UP PRIVATE SHOP'], minor: 777_00, out: true }]), s.signedIn, 'private.pdf', true)
  const [item] = await s.review()
  expect((await s.app.request(`/api/finance/statements/review/${item!.id}`, s.signedIn(jsonInit('POST', { choice: 'place' })))).status).toBe(200)
  const seen = (await s.get<{ transactions: { amountMinor: number; status: string }[] }>(`/api/finance/transactions?accountId=${accountId}`, s.asRavi)).transactions
  expect(seen).toContainEqual(expect.objectContaining({ amountMinor: 77_700, status: 'confirmed' }))
})

test('a statement row with the alert\'s reference confirms it whatever the amounts, and the statement\'s amount wins (TXN-10, TXN-13, review finding 4)', async () => {
  const s = await start()
  // The alert: ₹200.00 on 5 December, reference 100000000001; the bank settled ₹205.00 the next day.
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const accountId = await s.confirm()
  await s.uploads(await hdfc(10_000_00, [{ date: '06/12/2026', narration: ['UPI-RAVI EXAMPLE-ravi@madeup-MADE0000000-', 'Value Dt 06/12/2026 Ref 100000000001'], minor: 205_00, out: true }]))
  const after = await s.transactions(accountId)
  expect(after).toHaveLength(1)
  expect(after[0]).toMatchObject({ date: '2026-12-06', amountMinor: 20_500, status: 'confirmed' })
  expect(after[0]!.captures).toHaveLength(2)
})

test('a statement row with no reference confirms an alert of the same amount and direction within a day, when nothing else could be either (TXN-10, TXN-13, review finding 3)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const accountId = await s.confirm()
  await s.uploads(await hdfc(10_000_00, [{ date: '06/12/2026', narration: ['MADE-UP CHARGE'], minor: 200_00, out: true }]))
  const after = await s.transactions(accountId)
  expect(after).toHaveLength(1)
  expect(after[0]).toMatchObject({ date: '2026-12-06', status: 'confirmed' })
  expect(await s.review()).toEqual([])
})

test('a statement row with no reference two days from the alert is not merged by itself: it waits in Review (TXN-12, review finding 3)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const accountId = await s.confirm()
  await s.uploads(await hdfc(10_000_00, [{ date: '07/12/2026', narration: ['MADE-UP CHARGE'], minor: 200_00, out: true }]))
  expect((await s.review()).map((item) => item.kind)).toEqual(['finance.duplicate'])
  expect((await s.transactions(accountId)).map((t) => t.status)).toEqual(['provisional'])
})

test('a statement overlapping one already loaded knows the rows it shares with it, reference or not, and adds only the new ones (TXN-25, review finding 5)', async () => {
  const s = await start()
  const shared = { date: '05/12/2026', narration: ['MADE-UP CHARGE'], minor: 200_00, out: true }
  // Mid-month, then the whole month: one row in both.
  await s.uploads(await hdfc(10_000_00, [shared], '01/12/2026', '15/12/2026'), s.signedIn, 'mid-month.pdf')
  const accountId = await s.confirm()
  await s.uploads(await hdfc(10_000_00, [shared, { date: '20/12/2026', narration: ['MADE-UP LATER'], minor: 300_00, out: true }]), s.signedIn, 'month.pdf')
  expect(await s.review()).toEqual([])
  const made = await s.transactions(accountId)
  expect(made.map((t) => [t.date, t.amountMinor, t.captures.length])).toEqual([
    ['2026-12-20', 30_000, 1],
    ['2026-12-05', 20_000, 2],
  ])
})

test('in Review, a statement row is never offered the Transaction another row of its statement already is (TXN-12, review finding 5)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const accountId = await s.confirm()
  await s.uploads(
    await hdfc(10_000_00, [
      { date: '05/12/2026', narration: ['MADE-UP CHARGE ONE'], minor: 200_00, out: true },
      { date: '06/12/2026', narration: ['MADE-UP CHARGE TWO'], minor: 200_00, out: true },
    ]),
  )
  const [first, second] = await s.review()
  const [alerted] = await s.transactions(accountId)
  expect((await s.app.request(`/api/finance/review/${first!.id}`, s.signedIn(jsonInit('POST', { transactionId: alerted!.id })))).status).toBe(200)
  const view = await s.get<{ candidates: { id: string }[] }>(`/api/finance/review/${second!.id}`)
  expect(view.candidates.map((c) => c.id)).not.toContain(alerted!.id)
  expect((await s.app.request(`/api/finance/review/${second!.id}`, s.signedIn(jsonInit('POST', { transactionId: alerted!.id })))).status).toBe(400)
})

test('an Account proposed from a statement can be attached to an Account the Member has: its rows, balance and statement go with it, still confirmed (TXN-8, review finding 6)', async () => {
  const s = await start()
  await s.uploads(await hdfc(10_000_00, [{ date: '05/12/2026', narration: ['MADE-UP CHARGE'], minor: 200_00, out: true }]))
  const added = await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up existing savings', kind: 'savings', currency: 'INR', ownerId: s.ashaPerson, private: false })))
  const { id: target }: { id: string } = await added.json()
  const { proposed } = await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')
  const res = await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(jsonInit('POST', { accountId: target })))
  expect(res.status).toBe(200)
  expect((await s.transactions(target)).map((t) => [t.date, t.amountMinor, t.status])).toEqual([['2026-12-05', 20_000, 'confirmed']])
  const { accounts } = await s.get<{ accounts: { id: string; balanceMinor: number | null; balanceOn: string | null }[] }>('/api/finance/accounts')
  expect(accounts.find((a) => a.id === target)).toMatchObject({ balanceMinor: 980_000, balanceOn: '2026-12-31' })
  // The next statement checks its balance against this one, on the Account it now is.
  await s.uploads(await hdfc(9_800_00, [{ date: '05/01/2027', narration: ['MADE-UP LATER'], minor: 100_00, out: true }], '01/01/2027', '31/01/2027'), s.signedIn, 'january.pdf')
  expect(await s.review()).toEqual([])
})

test('attached onto the alert it is, a statement row keeps the Transaction confirmed with the statement\'s day (TXN-8, TXN-13, review finding 6)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const target = await s.confirm()
  // The same payment on a statement for an account ending the Almirah does not know yet: proposed, then attached.
  await s.uploads(await madeUpPdf(madeUpHdfcStatement('50100000009930', '01/12/2026', '31/12/2026', 10_000_00, [{ date: '06/12/2026', narration: ['UPI-RAVI EXAMPLE', 'Value Dt 06/12/2026 Ref 100000000001'], minor: 200_00, out: true }], 10)))
  const { proposed } = await s.get<{ proposed: { id: string }[] }>('/api/finance/accounts/proposed')
  expect((await s.app.request(`/api/finance/accounts/${proposed[0]!.id}/confirm`, s.signedIn(jsonInit('POST', { accountId: target })))).status).toBe(200)
  const after = await s.transactions(target)
  expect(after.map((t) => [t.date, t.status, t.captures.length])).toEqual([['2026-12-06', 'confirmed', 2]])
})

test('a statement\'s balance is checked once its last row leaves Review, however it leaves: dismissed too (TXN-24, review finding 8)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  // A second payment from the account that the statement does not show: the balance will not add up.
  await s.arrives(hdfcUpiDebit.fixtures[1])
  await s.confirm()
  await s.uploads(
    await hdfc(10_000_00, [
      { date: '08/12/2026', narration: ['MADE-UP CHARGE'], minor: 200_00, out: true },
      { date: '10/12/2026', narration: ['MADE-UP SNACK'], minor: 50_00, out: true },
    ]),
  )
  const waiting = await s.review()
  expect(waiting.map((item) => item.kind)).toEqual(['finance.duplicate'])
  expect((await s.app.request(`/api/review/${waiting[0]!.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  s.clock.now += 5 * 60_000
  for (let i = 0; i < 3; i++) await s.jobs.tick()
  expect((await s.review()).map((item) => item.kind)).toEqual(['finance.balance-gap'])
})

test('an earlier statement arriving later checks the next one again: a close that disagrees with its opening is flagged (TXN-24, review finding 9)', async () => {
  const s = await start()
  // November alone adds up, from its own opening balance.
  await s.uploads(await hdfc(10_000_00, [{ date: '05/11/2026', narration: ['MADE-UP CHARGE'], minor: 100_00, out: true }], '01/11/2026', '30/11/2026'), s.signedIn, 'november.pdf')
  await s.confirm()
  expect(await s.review()).toEqual([])
  // October closes at ₹9,000.00, but November opened at ₹10,000.00.
  await s.uploads(await hdfc(9_500_00, [{ date: '05/10/2026', narration: ['MADE-UP SHOP'], minor: 500_00, out: true }], '01/10/2026', '31/10/2026'), s.signedIn, 'october.pdf')
  const items = await s.review()
  expect(items.map((item) => item.kind)).toEqual(['finance.balance-gap'])
  expect(await s.get(`/api/finance/review/${items[0]!.id}`)).toMatchObject({ statement: { to: '2026-11-30', gapMinor: 100_000 } })
})

test('a gap across days no statement covers says so, and clears when the statement for them arrives and explains it (TXN-24, review finding 9)', async () => {
  const s = await start()
  await s.uploads(await hdfc(10_000_00, [{ date: '05/09/2026', narration: ['MADE-UP CHARGE'], minor: 1_000_00, out: true }], '01/09/2026', '30/09/2026'), s.signedIn, 'september.pdf')
  await s.confirm()
  // November opens at ₹9,500.00; October, not yet here, received ₹500.00.
  await s.uploads(await hdfc(9_500_00, [{ date: '05/11/2026', narration: ['MADE-UP SHOP'], minor: 100_00, out: true }], '01/11/2026', '30/11/2026'), s.signedIn, 'november.pdf')
  const [gap] = await s.review()
  expect(await s.get(`/api/finance/review/${gap!.id}`)).toMatchObject({ kind: 'finance.balance-gap', statement: { gapMinor: 50_000, uncovered: { from: '2026-10-01', to: '2026-10-31' } } })
  await s.uploads(await hdfc(9_000_00, [{ date: '15/10/2026', narration: ['MADE-UP REFUND'], minor: 500_00, out: false }], '01/10/2026', '31/10/2026'), s.signedIn, 'october.pdf')
  expect(await s.review()).toEqual([])
})

test('a statement email is set aside by rule even when a model had said to read its subject before; a Member\'s own say still wins (CAP-21, review finding 13)', async () => {
  const model = fakeModel({ verdict: 'read', extraction: {} })
  const s = await start({ model })
  const subject = 'ICICI Bank Statement from October 01, 2026 to October 31, 2026 for XXXXXXXX4321'
  await s.db.insertInto('subject_verdict').values({ id: 'made-up-verdict', sender: 'estatement@icici.bank.in', subject: normalised(subject, []), verdict: 'read', decided_by: 'model' }).execute()
  s.google.deliver('asha@example.test', { from: 'estatement@icici.bank.in', subject, text: 'Dear Customer, your account statement is attached. Made-up covering note.', date: s.clock.now - 60_000 })
  s.clock.now += 5 * 60_000
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  await s.hourly()
  expect(model.prompts).toEqual([])
  expect(await s.db.selectFrom('capture').select('status').where('kind', '=', 'unmatched').execute()).toEqual([{ status: 'ignored' }])
  // Had a Member said "read", it would be read: the rule never overrides them.
  await s.db.updateTable('subject_verdict').set({ verdict: 'read', decided_by: 'member' }).where('id', '=', 'made-up-verdict').execute()
  s.google.deliver('asha@example.test', { from: 'estatement@icici.bank.in', subject, text: 'Dear Customer, another made-up covering note.', date: s.clock.now - 60_000 })
  s.clock.now += 5 * 60_000
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  await s.hourly()
  expect(model.prompts.length).toBeGreaterThan(0)
})

test('a statement that fails a check its rule makes is not loaded, and its Review item names the page and the check (TXN-27, review finding 10)', async () => {
  const s = await start()
  const pages = madeUpHdfcStatement('50100000009914', '01/12/2026', '31/12/2026', 10_000_00, [{ date: '05/12/2026', narration: ['MADE-UP CHARGE'], minor: 1_000_00, out: true }], 10)
  // The printed debit total disagrees with the one row, though the balances still add up.
  const misprinted = pages.map((page) => page.map((word) => (word.text === '1,000.00' && word.y === 308 ? { ...word, text: '1,000.50' } : word)))
  await s.uploads(await madeUpPdf(misprinted))
  const [item] = await s.review()
  expect(await s.get(`/api/finance/review/${item!.id}`)).toMatchObject({ kind: 'finance.statement-unread', reason: 'Page 1: the printed debit total does not match the rows read.' })
  expect((await s.get<{ proposed: unknown[] }>('/api/finance/accounts/proposed')).proposed).toEqual([])
})

test('"Always for this Account": the Owner\'s later Private statements of that kind go on the shared Account by themselves; another Member\'s never do; turned off on the Account, they wait again (TXN-25)', async () => {
  const s = await start()
  // Each month opens where the last closed.
  const month = (from: string, to: string, day: string, minor: number, opening: number) => hdfc(opening, [{ date: day, narration: ['MADE-UP SHOP'], minor, out: true }], from, to)
  // November, open, proposes the Account, which Asha makes the Almirah's.
  await s.uploads(await month('01/11/2026', '30/11/2026', '09/11/2026', 100_00, 10_000_00), s.signedIn, 'november.pdf')
  const accountId = await s.confirm(null)
  await s.uploads(await month('01/12/2026', '31/12/2026', '09/12/2026', 101_00, 9_900_00), s.signedIn, 'december.pdf', true)
  const [held] = await s.review()
  expect((await s.app.request(`/api/finance/statements/review/${held!.id}`, s.signedIn(jsonInit('POST', { choice: 'place', always: true })))).status).toBe(200)
  // January, Private again: placed by itself.
  await s.uploads(await month('01/01/2027', '31/01/2027', '09/01/2027', 102_00, 9_799_00), s.signedIn, 'january.pdf', true)
  expect(await s.review()).toEqual([])
  expect((await s.transactions(accountId)).map((t) => t.amountMinor)).toEqual(expect.arrayContaining([10_100, 10_200]))
  // The Account says so, to Asha alone.
  const sees = async (as: As) => (await s.get<{ accounts: { id: string; statementsAlways: { id: string; says: string }[] }[] }>('/api/finance/accounts', as)).accounts.find((a) => a.id === accountId)!.statementsAlways
  const [said] = await sees(s.signedIn)
  expect(said!.says).toBe('Your Private HDFC Bank savings statements for this Account go on it by themselves, and everyone who sees it sees their rows.')
  expect(await sees(s.asRavi)).toEqual([])
  // Ravi's own Private statement for it still waits for him.
  await s.uploads(await month('01/02/2027', '28/02/2027', '09/02/2027', 103_00, 9_697_00), s.asRavi, 'ravi-february.pdf', true)
  expect((await s.review(s.asRavi)).map((item) => item.kind)).toEqual(['finance.statement-private'])
  // Turned off, Asha's next waits again.
  expect((await s.app.request(`/api/finance/accounts/${accountId}/always/${said!.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect(await sees(s.signedIn)).toEqual([])
  await s.uploads(await month('01/03/2027', '31/03/2027', '09/03/2027', 104_00, 9_594_00), s.signedIn, 'march.pdf', true)
  expect((await s.review()).map((item) => item.kind)).toEqual(['finance.statement-private'])
})

test('a PDF whose text could not be taken within the child\'s limits is said to its Owner, who may have it read again (review finding 11)', async () => {
  const s = await start()
  const form = new FormData()
  form.set('file', new File([new Uint8Array(await madeUpPdf('Made-up dense statement'))], 'dense.pdf', { type: 'application/pdf' }))
  form.set('private', 'false')
  expect((await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))).status).toBe(201)
  const { id } = await s.db.selectFrom('capture').select('id').where('kind', '=', 'document').executeTakeFirstOrThrow()
  // As the child answers past its reply budget: open, with no text.
  const overBudget: Pick<Core, 'document'> = { document: async () => ({ type: 'application/pdf', bytes: Buffer.alloc(0), state: 'open' }) }
  const scoped = s.visibility.scoped<StatementTables>({ personId: s.ashaPerson, role: 'full', guardianOf: [] })
  expect(await readOne(overBudget, scoped, id)).toBe('review')
  const [item] = await s.review()
  expect(await s.get(`/api/finance/review/${item!.id}`)).toMatchObject({ kind: 'finance.statement-unread', reason: 'Its text could not be read within the limits a PDF is given, so nothing was taken from it.' })
})

test('a card statement\'s printed total due sets the expected amount of its Bill\'s Cycle due after it, and of the Bill (CAT-20)', async () => {
  const s = await start()
  const res = await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up card', kind: 'credit_card', institution: 'HDFC Bank', ownerId: null, currency: 'INR' })))
  const { id: cardId }: { id: string } = await res.json()
  const finance: import('kysely').Kysely<any> = s.db // Finance's tables are not in the core's type
  await finance.insertInto('account_identifier').values({ id: 'made-up-card-identifier', account_id: cardId, type: 'card', value: '4321', holder_id: null }).execute()
  s.clock.now += 24 * 60 * 60_000
  for (let i = 0; i < 5; i++) await s.jobs.tick()
  type Bill = { id: string; kind: string; status: string; expectedMinor: number; cycles: { dueOn: string; expectedMinor: number }[] }
  const bills = async () => (await s.get<{ bills: Bill[] }>('/api/finance/bills')).bills.filter((bill) => bill.kind === 'card')
  const [suggested] = await bills()
  expect((await s.app.request(`/api/finance/bills/suggestions/${suggested!.id}/confirm`, s.signedIn(jsonInit('POST', { dueOn: '2026-12-03' })))).status).toBe(200)
  // HDFC's made-up statement to 13 November: a total due of ₹6,260.00, printed rounded to the rupee.
  await s.uploads(await madeUpPdf(statementRules.find((rule) => rule.id === 'hdfc.card-statement')!.fixtures[0]!.pages))
  const [bill] = await bills()
  expect(bill!.expectedMinor).toBe(626_000)
  expect(bill!.cycles.map((cycle) => [cycle.dueOn, cycle.expectedMinor])).toEqual([['2026-12-03', 626_000]])
})

test('placing a Private statement is consent for the Account it was asked about: if another Account is named by then, its Owner is asked again (final review, privacy 4)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const accountId = await s.confirm(null)
  await s.uploads(await hdfc(10_000_00, [{ date: '09/12/2026', narration: ['MADE-UP PRIVATE SHOP'], minor: 777_00, out: true }]), s.signedIn, 'private.pdf', true)
  const [item] = await s.review()
  // Meanwhile the statement's account number comes to name another Account others see.
  const added: { id: string } = await (await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up other savings', kind: 'savings', ownerId: null, currency: 'INR', institution: 'HDFC Bank' })))).json()
  await s.db.withTables<Pick<FinanceTables, 'account_identifier'>>().updateTable('account_identifier').set({ account_id: added.id }).where('account_id', '=', accountId).execute()
  expect((await s.app.request(`/api/finance/statements/review/${item!.id}`, s.signedIn(jsonInit('POST', { choice: 'place' })))).status).toBe(200)
  expect(await s.transactions(added.id)).toEqual([])
  const [again] = await s.review()
  expect(await s.get(`/api/finance/review/${again!.id}`)).toMatchObject({ kind: 'finance.statement-private', account: { id: added.id } })
})
