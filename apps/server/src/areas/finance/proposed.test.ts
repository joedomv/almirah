import { expect, test } from 'vitest'
import { ALMIRAH } from '../../core/secrets/secrets.ts'
import { addressOf } from '../../core/sources/capturing.ts'
import { createFakeGoogle, startSignedIn } from '../../test-support.ts'
import { spenderOf } from './proposed.ts'
import { hdfcUpiDebit } from './parsers/hdfc-upi-debit.ts'

// From an alert in a Member's Gmail to a Transaction on a confirmed Account: CAP-15 to CAP-17, TXN-6 to TXN-8, TXN-16, TXN-17.

const json = (method: string, body?: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const [upi] = hdfcUpiDebit.fixtures

/** Asha and Ravi, both Full Members; Asha's Gmail is connected and HDFC Bank's two domains are Tracked. */
async function start() {
  const google = createFakeGoogle()
  const clock = { now: Date.parse('2026-12-06T10:00:00Z') }
  const s = await startSignedIn(() => clock.now, undefined, undefined, google.fetch)
  const asRavi = await s.join()
  await s.secrets.set('google-client-id', ALMIRAH, google.clientId)
  await s.secrets.set('google-client-secret', ALMIRAH, google.clientSecret)
  for (const address of ['hdfcbank.bank.in', 'hdfcbank.net']) await s.app.request('/api/sources/senders', s.signedIn(json('POST', { address, area: 'finance' })))
  const started: { url: string } = await (await s.app.request('/api/sources/gmail/connect', s.signedIn(json('POST')))).json()
  const state = new URL(started.url).searchParams.get('state') ?? ''
  await s.app.request(`/api/sources/gmail/callback?${new URLSearchParams({ state, code: google.consent('asha@example.test', started.url) })}`)
  await s.app.request('/api/sources/gmail/confirm', s.signedIn(json('POST')))
  type As = typeof s.signedIn
  /** An alert arrives in Asha's inbox, and the jobs run until nothing is due. */
  const arrives = async (alert = upi!) => {
    google.deliver('asha@example.test', { from: addressOf(alert.from), subject: alert.subject, text: alert.text, date: clock.now - 60_000 })
    clock.now += 5 * 60_000
    for (let i = 0; i < 5; i++) await s.jobs.tick()
  }
  const get = async <T>(path: string, as: As = s.signedIn): Promise<T> => (await s.app.request(path, as())).json()
  const ashaPerson = (await get<{ member: { personId: string } }>('/api/me')).member.personId
  return { ...s, asRavi, arrives, get, ashaPerson }
}

interface Proposed {
  proposed: { id: string; institution: string; kind: string; currency: string; identifiers: { type: string; value: string }[]; transactions: number }[]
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
  expect(JSON.parse(captures[0].fields)).toEqual(upi!.fields)
})

test('an alert for an account the Almirah does not know proposes one, seen only by the Member whose inbox it came from (TXN-6, TXN-7)', async () => {
  const s = await start()
  await s.arrives()
  const ashas = await s.get<Proposed>('/api/finance/accounts/proposed')
  expect(ashas.proposed).toEqual([{ id: expect.any(String), name: 'HDFC Bank ending 9914', institution: 'HDFC Bank', kind: 'savings', currency: 'INR', identifiers: [{ type: 'account', value: '9914', holderId: null }], transactions: 1 }])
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
