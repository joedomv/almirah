import { maskedFields } from '../../core/sources/capturing.ts'
import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { jsonInit as json, madeUpPdf, startWithAlerts } from '../../test-support.ts'
import { spenderOf } from './merging.ts'
import { hdfcNachDebit } from './parsers/hdfc-nach-debit.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'
import type { FinanceTables } from './schema/tables.ts'

// From an alert in a Member's Gmail to a Transaction on a confirmed Account: CAP-15 to CAP-17, TXN-6 to TXN-8, TXN-16, TXN-17.

const [upi] = hdfcUpiDebit.fixtures

const start = startWithAlerts

interface Proposed {
  proposed: { id: string; institution: string; kind: string; currency: string; identifiers: { type: string; value: string }[]; transactions: number; emails: number }[]
}

test("an HDFC UPI debit alert becomes a Capture of its kind, with the fields its rule read, and who and what produced it (CAP-15 to CAP-17)", async () => {
  const s = await start()
  await s.arrives()
  const captures = await s.visibility.scoped<any>({ personId: s.ashaPerson, role: 'full', guardianOf: [] }).selectFrom('capture').selectAll().execute()
  expect(captures).toEqual([
    expect.objectContaining({
      kind: 'finance.alert.hdfc.upi-debit',
      person_id: s.ashaPerson,
      source: 'gmail',
      produced_by: 'rule:hdfc.upi-debit',
      status: 'merged',
      private: 1,
      raw_text: expect.stringContaining('is debited from your account ending 9914'),
    }),
  ])
  expect(JSON.parse(captures[0].fields)).toEqual({ ...upi!.fields, reference: 'XXXXXXXX0001' })
})

test('an alert for an account the Almirah does not know proposes one, seen only by the Member whose inbox it came from (TXN-6, TXN-7)', async () => {
  const s = await start()
  await s.arrives()
  const ashas = await s.get<Proposed>('/api/finance/accounts/proposed')
  expect(ashas.proposed).toEqual([{ id: expect.any(String), name: 'HDFC Bank ending 9914', institution: 'HDFC Bank', kind: 'savings', currency: 'INR', identifiers: [{ type: 'account', value: '9914', holderId: null }], transactions: 1, emails: 1 }])
  // Not among the Accounts until it is confirmed, for her either.
  expect((await s.get<{ accounts: unknown[] }>('/api/finance/accounts')).accounts).toEqual([])
  // Ravi, a Full Member too, sees nothing of it anywhere.
  expect(await s.get<Proposed>('/api/finance/accounts/proposed', s.asRavi)).toEqual({ proposed: [] })
  expect((await s.get<{ accounts: unknown[] }>('/api/finance/accounts', s.asRavi)).accounts).toEqual([])
  const id = ashas.proposed[0]!.id
  expect((await s.app.request(`/api/finance/transactions?accountId=${id}`, s.asRavi())).status).toBe(404)
})

test('a second alert for the same account joins the proposed Account instead of proposing another (TXN-6)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  await s.arrives(hdfcUpiDebit.fixtures[1])
  const { proposed } = await s.get<Proposed>('/api/finance/accounts/proposed')
  expect(proposed).toHaveLength(1)
  expect(proposed[0]!.transactions).toBe(2)
})

interface Transactions {
  transactions: Record<string, unknown>[]
}

test('until Asha confirms it, her proposed Account and its Transaction and Capture are absent from every answer to Ravi; after, they show (acceptance 8, TXN-8)', async () => {
  const s = await start()
  await s.arrives()
  const [proposed] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  // Ravi cannot confirm it, or change it, or read its Transactions.
  expect((await s.app.request(`/api/finance/accounts/${proposed!.id}/confirm`, s.asRavi(json('POST', { name: 'Mine now', ownerId: null, private: false })))).status).toBe(404)
  expect((await s.app.request(`/api/finance/accounts/${proposed!.id}`, s.asRavi(json('PATCH', { name: 'Mine now' })))).status).toBe(404)
  // Asha cannot change it except by confirming it.
  expect((await s.app.request(`/api/finance/accounts/${proposed!.id}`, s.signedIn(json('PATCH', { private: false })))).status).toBe(409)

  const res = await s.app.request(`/api/finance/accounts/${proposed!.id}/confirm`, s.signedIn(json('POST', { name: 'Made-up family savings', ownerId: null, private: false })))
  expect(res.status).toBe(200)
  expect(await s.get<Proposed>('/api/finance/accounts/proposed')).toEqual({ proposed: [] })
  const ravis = await s.get<{ accounts: Record<string, unknown>[] }>('/api/finance/accounts', s.asRavi)
  expect(ravis.accounts).toEqual([expect.objectContaining({ id: proposed!.id, name: 'Made-up family savings', ownerId: null, private: false, identifiers: [{ type: 'account', value: '9914', holderId: null }] })])
  // TXN-16: the Transaction, with every field it holds. TXN-17: the Almirah owns the Account, so the Spender is the inbox's Member.
  expect(await s.get<Transactions>(`/api/finance/transactions?accountId=${proposed!.id}`, s.asRavi)).toEqual({
    transactions: [
      {
        id: expect.any(String),
        accountId: proposed!.id,
        date: '2026-12-05',
        time: null,
        amountMinor: 20_000,
        currency: 'INR',
        direction: 'debit',
        description: 'RAVI KUMAR',
        spenderId: s.ashaPerson,
        notes: null,
        status: 'provisional',
        originalAmountMinor: null,
        originalCurrency: null,
        captures: [expect.any(String)],
        transfer: null,
        refundOf: null,
        // A UPI payment to an individual's name: a person, who waits under People (CAT-3, CAT-12).
        payee: { id: expect.any(String), name: 'Ravi Kumar', kind: 'person' },
        category: { id: expect.any(String), name: 'Uncategorised › People', suggested: false },
      },
    ],
  })
  // The Capture is no longer Private: it follows its Account.
  const ravi = await s.get<{ member: { personId: string } }>('/api/me', s.asRavi)
  expect(await s.visibility.scoped<any>({ personId: ravi.member.personId, role: 'full', guardianOf: [] }).selectFrom('capture').select('kind').execute()).toEqual([{ kind: 'finance.alert.hdfc.upi-debit' }])
})

test("confirmed as owned by another Person, the Account's Transactions take that Person as Spender (TXN-17)", async () => {
  const s = await start()
  await s.arrives()
  const ravi = (await s.get<{ member: { personId: string } }>('/api/me', s.asRavi)).member.personId
  const [proposed] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  await s.app.request(`/api/finance/accounts/${proposed!.id}/confirm`, s.signedIn(json('POST', { name: "Made-up Ravi's savings", ownerId: ravi, private: false })))
  const { transactions } = await s.get<Transactions>(`/api/finance/transactions?accountId=${proposed!.id}`)
  expect(transactions.map((t) => t.spenderId)).toEqual([ravi])
})

test('confirmed as Private and her own, it stays hidden from Ravi, and so does its Capture (TXN-8)', async () => {
  const s = await start()
  await s.arrives()
  const [proposed] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  expect((await s.app.request(`/api/finance/accounts/${proposed!.id}/confirm`, s.signedIn(json('POST', { name: 'Made-up own savings', ownerId: s.ashaPerson, private: true })))).status).toBe(200)
  expect((await s.get<{ accounts: { private: boolean }[] }>('/api/finance/accounts')).accounts).toEqual([expect.objectContaining({ private: true })])
  expect((await s.get<{ accounts: unknown[] }>('/api/finance/accounts', s.asRavi)).accounts).toEqual([])
  expect((await s.app.request(`/api/finance/transactions?accountId=${proposed!.id}`, s.asRavi())).status).toBe(404)
})

test('confirming needs a name, an Owner and a Private setting (TXN-8)', async () => {
  const s = await start()
  await s.arrives()
  const [proposed] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  const confirm = (body: unknown) => s.app.request(`/api/finance/accounts/${proposed!.id}/confirm`, s.signedIn(json('POST', body)))
  expect((await confirm({ ownerId: null, private: false })).status).toBe(400)
  expect((await confirm({ name: 'Made-up', private: false })).status).toBe(400)
  expect((await confirm({ name: 'Made-up', ownerId: null })).status).toBe(400)
  expect((await s.get<Proposed>('/api/finance/accounts/proposed')).proposed).toHaveLength(1)
})

test('instead, she adds the identifier to an Account she has: it takes the Transactions, and the proposal goes; later alerts go there too (TXN-8)', async () => {
  const s = await start()
  const added = await s.app.request('/api/finance/accounts', s.signedIn(json('POST', { name: 'Made-up joint savings', kind: 'savings', institution: 'HDFC Bank', currency: 'INR', ownerId: null })))
  const { id: existing } = await added.json()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const [proposed] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  expect((await s.app.request(`/api/finance/accounts/${proposed!.id}/confirm`, s.signedIn(json('POST', { accountId: 'made-up' })))).status).toBe(400)
  expect((await s.app.request(`/api/finance/accounts/${proposed!.id}/confirm`, s.signedIn(json('POST', { accountId: existing })))).status).toBe(200)

  expect(await s.get<Proposed>('/api/finance/accounts/proposed')).toEqual({ proposed: [] })
  const { accounts } = await s.get<{ accounts: { id: string; identifiers: unknown[] }[] }>('/api/finance/accounts')
  expect(accounts).toEqual([expect.objectContaining({ id: existing, identifiers: [{ type: 'account', value: '9914', holderId: null }] })])
  await s.arrives(hdfcUpiDebit.fixtures[1])
  expect(await s.get<Proposed>('/api/finance/accounts/proposed')).toEqual({ proposed: [] })
  const { transactions } = await s.get<Transactions>(`/api/finance/transactions?accountId=${existing}`, s.asRavi)
  expect(transactions.map((t) => t.amountMinor)).toEqual([20_000, 142_050])
})

test('the Spender is the card holder when one is named, else a Person who owns the Account, else the inbox\'s Member (TXN-17)', () => {
  expect(spenderOf('holder', 'owner', 'inbox')).toBe('holder')
  expect(spenderOf(null, 'owner', 'inbox')).toBe('owner')
  expect(spenderOf(null, null, 'inbox')).toBe('inbox')
})

const confirm = (s: Awaited<ReturnType<typeof start>>, id: string, body: unknown) => s.app.request(`/api/finance/accounts/${id}/confirm`, s.signedIn(json('POST', body)))

test("a Guardian of the inbox's Member gets nothing of the proposal either: not by any read, not by an error, and not by an alert of their own (TXN-7)", async () => {
  const s = await start()
  // Ravi is made Asha's Guardian, so the ordinary Private rule would show him her Private records.
  await s.db.insertInto('guardian').values({ id: 'made-up-guardian', person_id: s.ashaPerson, guardian_id: s.raviPerson }).execute()
  await s.arrives()
  const [proposal] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  for (const table of ['account', 'account_identifier', 'transaction', 'transaction_capture', 'capture']) expect(await s.seen(s.raviPerson, table), table).toEqual([])
  // His requests about it are answered exactly as about an id that does not exist.
  for (const id of [proposal!.id, 'made-up-missing']) {
    expect((await s.app.request(`/api/finance/accounts/${id}`, s.asRavi(json('PATCH', { name: 'Made-up' })))).status, id).toBe(404)
    expect((await s.app.request(`/api/finance/accounts/${id}/confirm`, s.asRavi(json('POST', { name: 'Made-up', ownerId: null, private: false })))).status, id).toBe(404)
    expect((await s.app.request(`/api/finance/transactions?accountId=${id}`, s.asRavi())).status, id).toBe(404)
  }
  // The same account's alert in his own inbox proposes his own Account; it never joins hers.
  await s.connect(s.asRavi, 'ravi@example.test')
  await s.arrives(upi, 'ravi@example.test')
  const his = (await s.get<Proposed>('/api/finance/accounts/proposed', s.asRavi)).proposed
  expect(his.map((p) => p.id)).not.toContain(proposal!.id)
  expect(his).toEqual([expect.objectContaining({ transactions: 1 })])
  expect((await s.get<Proposed>('/api/finance/accounts/proposed')).proposed).toEqual([expect.objectContaining({ id: proposal!.id, transactions: 1 })])
})

test('someone else\'s proposal does not change what "As visible to you" says to anyone (TXN-7, APP-10)', async () => {
  const s = await start()
  const before = [await s.get<{ asVisibleToYou: boolean }>('/api/finance/accounts', s.asRavi), await s.get<{ asVisibleToYou: boolean }>('/api/finance/net-worth', s.asRavi)]
  await s.arrives()
  const after = [await s.get<{ asVisibleToYou: boolean }>('/api/finance/accounts', s.asRavi), await s.get<{ asVisibleToYou: boolean }>('/api/finance/net-worth', s.asRavi)]
  expect(after).toEqual(before)
  expect(before.map((answer) => answer.asVisibleToYou)).toEqual([false, false])
})

test('once linked to a confirmed Account, a Capture is seen exactly as that Account is, also after the Account is made Private, and for alerts that come later (TXN-8)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const [proposal] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  await confirm(s, proposal!.id, { name: 'Made-up savings', ownerId: s.ashaPerson, private: false })
  await s.arrives(hdfcUpiDebit.fixtures[1])
  expect(await s.seen(s.raviPerson, 'capture')).toHaveLength(2)
  await s.app.request(`/api/finance/accounts/${proposal!.id}`, s.signedIn(json('PATCH', { private: true })))
  expect(await s.seen(s.raviPerson, 'capture')).toEqual([])
  expect(await s.seen(s.ashaPerson, 'capture')).toHaveLength(2)
})

test('a Member whose Captures stand behind a shared Transaction can still leave; the Transaction stays (TXN-8, HH-27, HH-28)', async () => {
  const s = await start()
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const [proposal] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  await confirm(s, proposal!.id, { name: 'Made-up family savings', ownerId: null, private: false })
  // A later alert, whose Capture was made Private to her when it arrived.
  await s.arrives(hdfcUpiDebit.fixtures[1])
  const archive = await s.get<{ digest: string; shared: { id: string }[] }>('/api/members/me/archive')
  const left = await s.app.request('/api/members/me/leave', s.signedIn(json('POST', { digest: archive.digest, owners: Object.fromEntries(archive.shared.map((record) => [record.id, null])) })))
  expect(left.status).toBe(200)
  const { transactions } = await s.get<{ transactions: unknown[] }>(`/api/finance/transactions?accountId=${proposal!.id}`, s.asRavi)
  expect(transactions).toHaveLength(2)
})

test("an alert never goes to another Member's Account, however visible it is: it proposes one of the inbox's own (TXN-8)", async () => {
  const s = await start()
  // Ravi's own HDFC account ending 9914, confirmed and open to every Full Member.
  await s.connect(s.asRavi, 'ravi@example.test')
  await s.arrives(upi, 'ravi@example.test')
  const [his] = (await s.get<Proposed>('/api/finance/accounts/proposed', s.asRavi)).proposed
  await s.app.request(`/api/finance/accounts/${his!.id}/confirm`, s.asRavi(json('POST', { name: "Made-up Ravi's savings", ownerId: s.raviPerson, private: false })))
  await s.arrives()
  expect((await s.get<Transactions>(`/api/finance/transactions?accountId=${his!.id}`)).transactions).toHaveLength(1)
  expect((await s.get<Proposed>('/api/finance/accounts/proposed')).proposed).toEqual([expect.objectContaining({ transactions: 1 })])
})

test('an alert that matches two of the inbox\'s Accounts goes to Review, and makes no Transaction (TXN-8)', async () => {
  const s = await start()
  const add = async (name: string, ownerId: string | null) => {
    const { id }: { id: string } = await (await s.app.request('/api/finance/accounts', s.signedIn(json('POST', { name, kind: 'savings', institution: 'HDFC Bank', currency: 'INR', ownerId })))).json()
    // Set up directly: no screen yet gives an Account a second identifier.
    await s.visibility.scoped<FinanceTables>({ personId: s.ashaPerson, role: 'full', guardianOf: [] }).insert('account_identifier', { id: `made-up-${name}`, account_id: id, type: 'account', value: '9914' })
    return id
  }
  const accounts = [await add('one', s.ashaPerson), await add('two', null)]
  await s.arrives()
  expect(await s.seen(s.ashaPerson, 'capture')).toEqual([expect.objectContaining({ status: 'review' })])
  for (const id of accounts) expect((await s.get<Transactions>(`/api/finance/transactions?accountId=${id}`)).transactions).toEqual([])
  expect((await s.get<Proposed>('/api/finance/accounts/proposed')).proposed).toEqual([])
})

test("attaching to an Account with no institution gives it the proposal's, so later alerts find it; a different institution is refused (TXN-8)", async () => {
  const s = await start()
  const add = async (institution: string | null) => {
    const { id }: { id: string } = await (await s.app.request('/api/finance/accounts', s.signedIn(json('POST', { name: `Made-up ${institution}`, kind: 'savings', institution, currency: 'INR', ownerId: null })))).json()
    return id
  }
  const icici = await add('ICICI Bank')
  const blank = await add(null)
  await s.arrives(hdfcUpiDebit.fixtures[0])
  const [proposal] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  expect((await confirm(s, proposal!.id, { accountId: icici })).status).toBe(400)
  expect((await s.get<Proposed>('/api/finance/accounts/proposed')).proposed).toHaveLength(1)
  expect((await confirm(s, proposal!.id, { accountId: blank })).status).toBe(200)
  await s.arrives(hdfcUpiDebit.fixtures[1])
  expect((await s.get<Proposed>('/api/finance/accounts/proposed')).proposed).toEqual([])
  const { accounts } = await s.get<{ accounts: { id: string; institution: string | null }[] }>('/api/finance/accounts')
  expect(accounts.find((a) => a.id === blank)?.institution).toBe('HDFC Bank')
  expect((await s.get<Transactions>(`/api/finance/transactions?accountId=${blank}`)).transactions).toHaveLength(2)
})

test.each([
  ['a day that does not exist', (text: string) => text.replace('05-12-26', '31-02-26')],
  ['an amount of zero', (text: string) => text.replace('Rs.200.00', 'Rs.0.00')],
  ['an amount with stray commas', (text: string) => text.replace('Rs.200.00', 'Rs.2,00.00')],
])('an alert with %s goes to Review and never becomes a Transaction (TXN-29)', async (_what, change) => {
  const s = await start()
  await s.arrives({ ...upi!, text: change(upi!.text!) })
  expect(await s.seen(s.ashaPerson, 'capture')).toEqual([expect.objectContaining({ kind: 'finance.alert.hdfc.upi-debit', status: 'review' })])
  expect(await s.seen(s.ashaPerson, 'transaction')).toEqual([])
  expect((await s.get<Proposed>('/api/finance/accounts/proposed')).proposed).toEqual([])
})

test('an alert sent as HTML only is read from its words, and its Capture keeps the HTML as it came (CAP-16, CAP-17)', async () => {
  const s = await start()
  const html = hdfcUpiDebit.fixtures.find((fixture) => fixture.html)!
  await s.arrives(html)
  expect((await s.get<Proposed>('/api/finance/accounts/proposed')).proposed).toEqual([expect.objectContaining({ transactions: 1 })])
  const [capture] = await s.seen(s.ashaPerson, 'capture')
  expect(capture).toMatchObject({ kind: 'finance.alert.hdfc.upi-debit', status: 'merged', raw_text: expect.stringContaining('Rs.<span style="font-weight:bold">350.00</span>') })
  expect(JSON.parse(capture.fields)).toEqual(maskedFields(html.fields))
})

test('each proposed Account says how many emails it was proposed from: two alerts for one payment are one Transaction and two emails (APP-29)', async () => {
  const s = await start()
  await s.arrives({ ...upi!, messageId: '<made-up-first@example.test>' })
  await s.arrives({ ...upi!, messageId: '<made-up-second@example.test>' })
  const [proposed] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  expect([proposed!.transactions, proposed!.emails]).toEqual([1, 2])
})

test("each Account shows its last alert email's own date, and warns from the 30th day with statement rows but no alert (APP-32, #55 review finding 9)", async () => {
  const s = await start()
  await s.arrives()
  const [proposed] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  await s.app.request(`/api/finance/accounts/${proposed!.id}/confirm`, s.signedIn(json('POST', { name: 'Made-up savings', ownerId: null, private: false })))
  const account = async () => (await s.get<{ accounts: { lastAlertOn: string | null; alertsMissing: boolean }[] }>('/api/finance/accounts')).accounts[0]!
  expect(await account()).toMatchObject({ lastAlertOn: '2026-12-05', alertsMissing: false })
  // The same payment's alert again, dated two days on: it joins the Transaction of the 5th, and is the last alert, of the 7th.
  await s.arrives({ ...upi!, text: upi!.text!.replace('on 05-12-26', 'on 07-12-26'), messageId: '<made-up-later-copy@example.test>' })
  expect((await s.get<{ transactions: unknown[] }>(`/api/finance/transactions?accountId=${proposed!.id}`)).transactions).toHaveLength(1)
  expect(await account()).toMatchObject({ lastAlertOn: '2026-12-07', alertsMissing: false })

  // Long after, with alerts only: nothing to compare them with.
  s.clock.now = Date.parse('2027-01-20T10:00:00Z')
  expect(await account()).toMatchObject({ alertsMissing: false })

  // A statement row: a Transaction from a Capture that came from a Document (#48 writes these).
  const form = new FormData()
  form.set('file', new File([new Uint8Array(await madeUpPdf('Made-up statement'))], 'statement.pdf', { type: 'application/pdf' }))
  form.set('private', 'false')
  await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))
  const db: Kysely<any> = s.db // Finance's tables, which the core's Database type does not name
  const capture = await s.db.selectFrom('capture').select('id').where('document_id', 'is not', null).executeTakeFirstOrThrow()
  const transactionId = 'made-up-statement-row'
  await db.insertInto('transaction').values({ id: transactionId, account_id: proposed!.id, on_date: '2027-01-02', at_time: null, amount_minor: 10_000, currency: 'INR', direction: 'debit', description: 'MADE-UP SHOP', spender_id: null, notes: null, status: 'confirmed', original_amount_minor: null, original_currency: null, reference: null, refund_of: null, payee_id: null, alias_id: null, category_id: null }).execute()
  await db.insertInto('transaction_capture').values({ id: 'made-up-link', transaction_id: transactionId, capture_id: capture.id }).execute()
  expect(await account()).toMatchObject({ lastAlertOn: '2026-12-07', alertsMissing: true })

  // The 29th day after the last alert: no warning yet. The 30th: the warning.
  s.clock.now = Date.parse('2027-01-05T10:00:00Z')
  expect(await account()).toMatchObject({ alertsMissing: false })
  s.clock.now = Date.parse('2027-01-06T10:00:00Z')
  expect(await account()).toMatchObject({ alertsMissing: true })
})

test('an email waiting in duplicate Review on a proposal counts among its emails; a Document does not (APP-29, #55 review finding 8)', async () => {
  const s = await start()
  // A NACH alert names a mandate, not a payment, so the same alert twice cannot be told apart: the second waits in Review.
  const [nach] = hdfcNachDebit.fixtures
  await s.arrives({ ...nach!, messageId: '<made-up-nach-1@example.test>' })
  await s.arrives({ ...nach!, messageId: '<made-up-nach-2@example.test>' })
  expect((await s.get<{ items: { kind: string }[] }>('/api/review')).items.map((item) => item.kind)).toEqual(['finance.duplicate'])
  const [proposed] = (await s.get<Proposed>('/api/finance/accounts/proposed')).proposed
  expect([proposed!.transactions, proposed!.emails]).toEqual([1, 2])

  // A statement row behind the same Transaction is no email.
  const form = new FormData()
  form.set('file', new File([new Uint8Array(await madeUpPdf('Made-up statement'))], 'statement.pdf', { type: 'application/pdf' }))
  form.set('private', 'true')
  await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))
  const db: Kysely<any> = s.db // Finance's tables, which the core's Database type does not name
  const capture = await db.selectFrom('capture').select('id').where('document_id', 'is not', null).executeTakeFirstOrThrow()
  const transaction = await db.selectFrom('transaction').select('id').where('account_id', '=', proposed!.id).executeTakeFirstOrThrow()
  await db.insertInto('transaction_capture').values({ id: 'made-up-statement-link', transaction_id: transaction.id, capture_id: capture.id }).execute()
  expect((await s.get<Proposed>('/api/finance/accounts/proposed')).proposed[0]!.emails).toBe(2)
})
