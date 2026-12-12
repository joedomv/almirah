import { sql, type Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'

const send = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** Asha (the first Member) and Ravi, both Full Members, each with a way to call the server as themselves. */
async function start() {
  const s = await startSignedIn(() => Date.parse('2026-03-04T10:00:00Z'))
  const member = async (as: (init?: RequestInit) => RequestInit) => {
    const call = async (path: string, init?: RequestInit) => {
      const res = await s.app.request(path, as(init))
      return { status: res.status, body: (await res.json().catch(() => null)) as any }
    }
    const me = String((await call('/api/me')).body.member.personId)
    return { call, personId: me, add: (account: object) => call('/api/finance/accounts', send('POST', account)) }
  }
  const asha = await member(s.signedIn)
  const ravi = await member(await s.join())
  return { ...s, asha, ravi }
}
const savings = { name: 'Made-up savings', kind: 'savings', institution: 'Example Bank', currency: 'INR' }

test('a Member adds an Account by hand, with a kind, an Owner and a balance (TXN-1, TXN-5)', async () => {
  const { asha } = await start()
  const added = await asha.add({ ...savings, ownerId: asha.personId, private: false, balanceMinor: 1_250_000 })
  expect(added.status).toBe(201)

  const { body } = await asha.call('/api/finance/accounts')
  expect(body.accounts).toEqual([
    {
      id: added.body.id,
      name: 'Made-up savings',
      kind: 'savings',
      institution: 'Example Bank',
      currency: 'INR',
      ownerId: asha.personId,
      private: false,
      inTotals: true,
      balanceMinor: 1_250_000,
      balanceOn: '2026-03-04',
      // HLD-26: no value from INDmoney.
      fromIndmoney: null,
      identifiers: [],
      // APP-32: added by hand, it has no alert email and no warning.
      lastAlertOn: null,
      alertsMissing: false,
      statementsAlways: [],
      // TXN-33: only an Overdraft loan has a limit and "available to withdraw".
      overdraft: null,
    },
  ])
  expect(body.asVisibleToYou).toBe(false)
})

test('every kind in TXN-2 is accepted, and nothing else', async () => {
  const { asha } = await start()
  const kinds = ['savings', 'credit_card', 'deposit', 'loan', 'overdraft_loan', 'wallet', 'investment', 'retirement', 'cash', 'other_asset']
  for (const kind of kinds) expect((await asha.add({ ...savings, kind, ownerId: null })).status).toBe(201)
  expect((await asha.add({ ...savings, kind: 'piggy_bank', ownerId: null })).status).toBe(400)
  expect((await asha.call('/api/finance/accounts')).body.accounts).toHaveLength(kinds.length)
})

test.each([
  ['no name', { name: ' ' }],
  ['a currency that is not an ISO code', { currency: 'rupees' }],
  ['a balance that is not whole minor units', { balanceMinor: 10.5 }],
  ['an Owner who is not a Person', { ownerId: 'nobody' }],
  ['a Private flag that is not true or false', { private: 'yes' }],
])('an Account with %s is refused', async (_what, wrong) => {
  const { asha } = await start()
  expect((await asha.add({ ...savings, ownerId: null, ...wrong })).status).toBe(400)
  expect((await asha.call('/api/finance/accounts')).body.accounts).toEqual([])
})

test('an Account with no balance yet is listed without one', async () => {
  const { asha } = await start()
  await asha.add({ ...savings, ownerId: null })
  expect((await asha.call('/api/finance/accounts')).body.accounts[0]).toMatchObject({ ownerId: null, balanceMinor: null, balanceOn: null })
})

test('a Private Account is seen by its Owner only, and the other Member is told their list is "as visible to you" (HH-21, APP-10)', async () => {
  const { asha, ravi } = await start()
  await asha.add({ ...savings, name: 'Made-up shared', ownerId: null, balanceMinor: 100_00 })
  const hidden = await asha.add({ ...savings, name: 'Made-up private', ownerId: asha.personId, private: true, balanceMinor: 5_000_00 })

  const forAsha = (await asha.call('/api/finance/accounts')).body
  expect(forAsha.accounts.map((a: any) => [a.name, a.private])).toEqual([['Made-up shared', false], ['Made-up private', true]])
  expect(forAsha.asVisibleToYou).toBe(false)

  const forRavi = (await ravi.call('/api/finance/accounts')).body
  expect(forRavi.accounts.map((a: any) => a.name)).toEqual(['Made-up shared'])
  expect(forRavi.asVisibleToYou).toBe(true)
  expect(JSON.stringify(forRavi)).not.toContain(hidden.body.id)
})

test('net worth counts only what the Viewer can see, in the Home currency, with loans and card balances negative; a balance with no rate for its currency is not valued (HLD-19, HLD-21, HLD-16)', async () => {
  const { asha, ravi } = await start()
  await asha.add({ ...savings, ownerId: null, balanceMinor: 100_000_00 })
  await asha.add({ ...savings, kind: 'credit_card', name: 'Made-up card', ownerId: ravi.personId, balanceMinor: 12_000_00 })
  await asha.add({ ...savings, kind: 'loan', name: 'Made-up loan', ownerId: null, balanceMinor: 30_000_00 })
  await asha.add({ ...savings, name: 'Made-up dollars', currency: 'USD', ownerId: null, balanceMinor: 500_00 })
  await asha.add({ ...savings, name: 'Made-up left out', ownerId: null, inTotals: false, balanceMinor: 7_00 })
  await asha.add({ ...savings, name: 'Made-up private', ownerId: asha.personId, private: true, balanceMinor: 5_000_00 })

  const today = { onDate: '2026-03-04', currency: 'INR', stale: 0, fromStatement: 0, unvalued: 1, unchecked: 0, hasAccounts: true }
  expect((await asha.call('/api/finance/net-worth')).body).toEqual({ ...today, totalMinor: 63_000_00, trend: [{ day: '2026-03-04', valueMinor: 63_000_00 }], asVisibleToYou: false })
  expect((await ravi.call('/api/finance/net-worth')).body).toEqual({ ...today, totalMinor: 58_000_00, trend: [{ day: '2026-03-04', valueMinor: 58_000_00 }], asVisibleToYou: true })
})

test('net worth says whether the Viewer sees any Account at all, whatever the scope, so Home needs no Accounts list (APP-31, #55 review finding 12)', async () => {
  const { asha, ravi } = await start()
  expect((await asha.call('/api/finance/net-worth')).body).toMatchObject({ totalMinor: 0, asVisibleToYou: false, hasAccounts: false })
  await asha.add({ ...savings, ownerId: asha.personId, balanceMinor: 100_00 })
  // Ravi's scope holds none of them; the Almirah still has an Account.
  expect((await asha.call(`/api/finance/net-worth?persons=${ravi.personId}`)).body).toMatchObject({ totalMinor: 0, asVisibleToYou: false, hasAccounts: true })
})

test('the newest Balance snapshot is the balance', async () => {
  const { asha, db } = await start()
  const { body } = await asha.add({ ...savings, ownerId: null, balanceMinor: 1_00 })
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a test reaches a Finance table the core's Database type does not list
  await db.insertInto('balance_snapshot' as never).values([
    { id: 'made-up-older', account_id: body.id, on_date: '2026-01-01', amount_minor: 9_00, source: 'member' },
    { id: 'made-up-newer', account_id: body.id, on_date: '2026-03-05', amount_minor: 2_00, source: 'member' },
  ] as never).execute()
  expect((await asha.call('/api/finance/accounts')).body.accounts[0]).toMatchObject({ balanceMinor: 2_00, balanceOn: '2026-03-05' })
})

test('only the Owner can mark an Account Private (HH-22)', async () => {
  const { asha, ravi } = await start()
  // Ravi adds an Account for Asha, and cannot make it Private for her.
  expect((await ravi.add({ ...savings, ownerId: asha.personId, private: true })).status).toBe(403)
  const open = await ravi.add({ ...savings, ownerId: asha.personId })
  const refused = await ravi.call(`/api/finance/accounts/${open.body.id}`, send('PATCH', { private: true }))
  expect(refused.status).toBe(403)
  expect(refused.body.error).toMatch(/Only its Owner/)
  expect((await ravi.call('/api/finance/accounts')).body.accounts).toHaveLength(1)

  expect((await asha.call(`/api/finance/accounts/${open.body.id}`, send('PATCH', { private: true }))).status).toBe(200)
  expect((await ravi.call('/api/finance/accounts')).body).toEqual({ accounts: [], asVisibleToYou: true })
})

test('marking an Account owned by the Almirah Private is refused (HH-22, acceptance 8)', async () => {
  const { asha } = await start()
  const added = await asha.add({ ...savings, ownerId: null, private: true })
  expect(added.status).toBe(403)
  expect(added.body.error).toBe('A record owned by the Almirah cannot be Private.')

  const shared = await asha.add({ ...savings, ownerId: null })
  expect((await asha.call(`/api/finance/accounts/${shared.body.id}`, send('PATCH', { private: true }))).status).toBe(403)
  // Nor by giving a Private Account to the Almirah.
  const mine = await asha.add({ ...savings, ownerId: asha.personId, private: true })
  expect((await asha.call(`/api/finance/accounts/${mine.body.id}`, send('PATCH', { ownerId: null }))).status).toBe(403)
  expect((await asha.call('/api/finance/accounts')).body.accounts.map((a: any) => [a.ownerId, a.private])).toEqual([[null, false], [asha.personId, true]])
})

test('to another Member, a Private Account is not there to change', async () => {
  const { asha, ravi } = await start()
  const hidden = await asha.add({ ...savings, ownerId: asha.personId, private: true })
  expect((await ravi.call(`/api/finance/accounts/${hidden.body.id}`, send('PATCH', { name: 'Made-up takeover', private: false }))).status).toBe(404)
  expect((await ravi.call('/api/finance/accounts/no-such-account', send('PATCH', { name: 'Made-up' }))).status).toBe(404)
  expect((await asha.call('/api/finance/accounts')).body.accounts[0]).toMatchObject({ name: 'Made-up savings', private: true })
})

test('a Member edits an Account they can see', async () => {
  const { asha, ravi } = await start()
  const { body } = await asha.add({ ...savings, ownerId: null })
  expect((await ravi.call(`/api/finance/accounts/${body.id}`, send('PATCH', { name: 'Made-up joint', inTotals: false, ownerId: ravi.personId }))).status).toBe(200)
  expect((await asha.call('/api/finance/accounts')).body.accounts[0]).toMatchObject({ name: 'Made-up joint', inTotals: false, ownerId: ravi.personId })
  expect((await ravi.call(`/api/finance/accounts/${body.id}`, send('PATCH', { kind: 'piggy_bank' }))).status).toBe(400)
})

test('Finance answers nobody who is not signed in', async () => {
  const { app } = await start()
  expect((await app.request('/api/finance/accounts')).status).toBe(401)
  expect((await app.request('/api/finance/net-worth')).status).toBe(401)
  expect((await app.request('/api/finance/accounts', send('POST', { ...savings, ownerId: null }))).status).toBe(401)
})

test.each(['null', '[]', '"made-up"', '5'])('a body of %s, which is JSON but no Account, is refused with a 400', async (body) => {
  const { asha } = await start()
  const raw = (method: string): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body })
  const { body: added } = await asha.add({ ...savings, ownerId: null })
  expect((await asha.call('/api/finance/accounts', raw('POST'))).status).toBe(400)
  expect((await asha.call(`/api/finance/accounts/${added.id}`, raw('PATCH'))).status).toBe(400)
})

test('an Account and its first balance are saved together or not at all', async () => {
  const { asha, db } = await start()
  // A made-up fault in the second of the two writes.
  await sql`create trigger made_up_fault before insert on balance_snapshot begin select raise(abort, 'made-up fault'); end`.execute(db)
  expect((await asha.add({ ...savings, ownerId: null, balanceMinor: 1_00 })).status).toBe(500)
  expect((await asha.call('/api/finance/accounts')).body.accounts).toEqual([])
})

test('a Member cannot take over another Member\'s Account, with or without making it Private (HH-22)', async () => {
  const { asha, ravi } = await start()
  const { body } = await asha.add({ ...savings, ownerId: asha.personId, balanceMinor: 9_00 })
  const path = `/api/finance/accounts/${body.id}`
  expect((await ravi.call(path, send('PATCH', { ownerId: ravi.personId, private: true }))).status).toBe(403)
  expect((await ravi.call(path, send('PATCH', { ownerId: ravi.personId }))).status).toBe(403)
  expect((await ravi.call(path, send('PATCH', { ownerId: null }))).status).toBe(403)
  expect((await asha.call('/api/finance/accounts')).body.accounts[0]).toMatchObject({ ownerId: asha.personId, private: false })
  // Its Owner can hand it over.
  expect((await asha.call(path, send('PATCH', { ownerId: ravi.personId }))).status).toBe(200)
})

test('changing an Account to an Owner who is not a Person is refused as a mistake, not as a secret', async () => {
  const { asha } = await start()
  const { body } = await asha.add({ ...savings, ownerId: null })
  expect((await asha.call(`/api/finance/accounts/${body.id}`, send('PATCH', { ownerId: 'nobody' }))).status).toBe(400)
})

test("an Account's first balance is dated the Almirah's day, not UTC's: added at 00:15 in Kolkata, it is that day's (final review, health 7)", async () => {
  const s = await startSignedIn(() => Date.parse('2026-12-11T18:45:00Z'))
  const me: { member: { personId: string } } = await (await s.app.request('/api/me', s.signedIn())).json()
  const res = await s.app.request('/api/finance/accounts', s.signedIn({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Made-up cash', kind: 'cash', currency: 'INR', ownerId: me.member.personId, balanceMinor: 100 }) }))
  expect(res.status).toBe(201)
  const finance: Kysely<any> = s.db
  expect(await finance.selectFrom('balance_snapshot').select('on_date').execute()).toEqual([{ on_date: '2026-12-12' }])
})
