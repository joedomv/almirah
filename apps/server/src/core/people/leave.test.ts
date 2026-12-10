import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { newId } from '../db/id.ts'
import { startSignedIn } from '../../test-support.ts'

type As = (init?: RequestInit) => RequestInit
const send = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** Asha and Ravi, both Full Members. Ravi owns a shared wallet and a Private jar. */
async function family() {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const call = async (as: As, path: string, init?: RequestInit) => {
    const res = await s.app.request(path, as(init))
    return { status: res.status, body: (await res.json().catch(() => null)) as any }
  }
  const personOf = async (as: As): Promise<string> => (await call(as, '/api/me')).body.member.personId
  const ids = { asha: await personOf(s.signedIn), ravi: await personOf(asRavi) }
  const account = async (as: As, ownerId: string, name: string, isPrivate: boolean): Promise<string> =>
    (await call(as, '/api/finance/accounts', send('POST', { name, kind: 'cash', currency: 'INR', ownerId, private: isPrivate, balanceMinor: 100 }))).body.id
  const wallet = await account(asRavi, ids.ravi, 'Made-up shared wallet', false)
  const jar = await account(asRavi, ids.ravi, 'Made-up private jar', true)
  const archive = (as: As) => call(as, '/api/members/me/archive')
  const leave = (as: As, body: unknown) => call(as, '/api/members/me/leave', send('POST', body))
  const signIn = (password = 'made-up correct staple') =>
    s.app.request('http://almirah.example.test/api/auth/sign-in/email', {
      ...send('POST', { email: 'ravi@example.test', password }),
      headers: { 'content-type': 'application/json', origin: 'http://almirah.example.test' },
    })
  const db: Kysely<any> = s.db // Finance's tables are not in the core's types
  const rows = async (table: string) => db.selectFrom(table).selectAll().execute()
  return { ...s, asAsha: s.signedIn, asRavi, call, ids, account, wallet, jar, archive, leave, signIn, db, rows }
}

test('downloading the archive deletes nothing and keeps the Member signed in; it can be downloaded again (HH-28)', async () => {
  const f = await family()
  const first = await f.archive(f.asRavi)
  expect(first.status).toBe(200)
  expect(first.body.archive.records.account.map((a: any) => a.id)).toEqual([f.jar])
  expect(first.body.archive.records.balance_snapshot).toEqual([expect.objectContaining({ account_id: f.jar, amount_minor: 100 })])
  expect(first.body.digest).toMatch(/^[0-9a-f]{64}$/)
  // The Accounts others can see are not in it: they stay, and need a new Owner.
  expect(first.body.shared).toEqual([{ table: 'account', id: f.wallet, name: 'Made-up shared wallet' }])
  expect(first.body.newOwners).toEqual([{ id: f.ids.asha, name: 'Asha Example' }])

  expect((await f.archive(f.asRavi)).body.digest).toBe(first.body.digest)
  expect((await f.rows('account')).map((a: any) => a.id).sort()).toEqual([f.wallet, f.jar].sort())
  expect((await f.call(f.asRavi, '/api/me')).status).toBe(200)
})

test('leaving with the digest of the saved archive deletes the Private records, hands over the shared ones, and ends the login, together (HH-27, HH-28)', async () => {
  const f = await family()
  const { digest } = (await f.archive(f.asRavi)).body
  const left = await f.leave(f.asRavi, { digest, owners: { [f.wallet]: f.ids.asha } })
  expect(left.status).toBe(200)

  expect((await f.rows('account')).map((a: any) => [a.id, a.owner_id])).toEqual([[f.wallet, f.ids.asha]])
  expect((await f.rows('balance_snapshot')).map((b: any) => b.account_id)).toEqual([f.wallet])
  expect((await f.call(f.asRavi, '/api/me')).status).toBe(401)
  expect((await f.signIn()).status).toBe(401)
  // His Person stays, so history still adds up.
  expect((await f.call(f.asAsha, '/api/people')).body.people.find((p: any) => p.id === f.ids.ravi)).toMatchObject({ name: 'Ravi Example', left: true })
})

test('a shared Account can be handed to the Almirah, even by a Limited Member who will not see it afterwards (HH-27)', async () => {
  const f = await family()
  const asKavi = await f.join('Kavi Example', 'kavi@example.test', 'limited')
  const kavi: string = (await f.call(asKavi, '/api/me')).body.member.personId
  const savings = await f.account(asKavi, kavi, 'Made-up savings', false)
  const { digest, shared } = (await f.archive(asKavi)).body
  expect(shared.map((r: any) => r.id)).toEqual([savings])
  expect((await f.leave(asKavi, { digest, owners: { [savings]: null } })).status).toBe(200)
  expect((await f.rows('account')).find((a: any) => a.id === savings)?.owner_id).toBeNull()
})

test('leaving is refused, and nothing changes, without the digest of the archive as it stands now (HH-28)', async () => {
  const f = await family()
  const { digest } = (await f.archive(f.asRavi)).body
  expect((await f.leave(f.asRavi, { owners: { [f.wallet]: null } })).status).toBe(400)
  // A Private record added after the archive was saved is not in it.
  await f.account(f.asRavi, f.ids.ravi, 'Made-up later jar', true)
  const stale = await f.leave(f.asRavi, { digest, owners: { [f.wallet]: null } })
  expect(stale.status).toBe(409)
  expect(stale.body.error).toMatch(/Save them again/)
  expect(await f.rows('account')).toHaveLength(3)
  expect((await f.call(f.asRavi, '/api/me')).status).toBe(200)
})

test('leaving is refused, and nothing changes, until every shared record has a new Owner (HH-27)', async () => {
  const f = await family()
  const { digest } = (await f.archive(f.asRavi)).body
  for (const owners of [{}, { [f.wallet]: f.ids.ravi }, { [f.wallet]: 'made-up-person' }]) {
    expect((await f.leave(f.asRavi, { digest, owners })).status, JSON.stringify(owners)).toBe(400)
  }
  expect(await f.rows('account')).toHaveLength(2)
  expect((await f.call(f.asRavi, '/api/me')).status).toBe(200)
})

test('a reset link made before a Member left no longer works, and a Member who left is given no session (HH-27)', async () => {
  const f = await family()
  const { link } = (await f.call(f.asAsha, '/api/reset-links', send('POST', { email: 'ravi@example.test' }))).body
  const token = new URL(link).searchParams.get('token')!
  const { digest } = (await f.archive(f.asRavi)).body
  expect((await f.leave(f.asRavi, { digest, owners: { [f.wallet]: null } })).status).toBe(200)

  const reset = await f.app.request('/reset-password', { method: 'POST', body: new URLSearchParams({ token, password: 'made-up brand new words' }) })
  expect(reset.status).toBeGreaterThanOrEqual(400)
  expect((await f.signIn('made-up brand new words')).status).toBe(401)
  expect((await f.call(f.asAsha, '/api/reset-links', send('POST', { email: 'ravi@example.test' }))).status).toBe(404)

  // Even a password that came back some other way, such as a restored backup, signs nobody in.
  const member = await f.db.selectFrom('member').select('id').where('email', '=', 'ravi@example.test').executeTakeFirstOrThrow()
  const hash = await (await import('better-auth/crypto')).hashPassword('made-up correct staple')
  const at = new Date().toISOString()
  await f.db.insertInto('credential').values({ id: newId(), accountId: member.id, providerId: 'credential', userId: member.id, password: hash, createdAt: at, updatedAt: at }).execute()
  expect((await f.signIn()).status).not.toBe(200)
})

test('the last Full Member cannot leave (HH-13)', async () => {
  const f = await family()
  const { digest } = (await f.archive(f.asRavi)).body
  expect((await f.leave(f.asRavi, { digest, owners: { [f.wallet]: null } })).status).toBe(200)
  expect((await f.leave(f.asAsha, { digest: (await f.archive(f.asAsha)).body.digest, owners: {} })).status).toBe(409)
  expect((await f.call(f.asAsha, '/api/me')).status).toBe(200)
})

test('two Full Members leaving at once leave one Full Member (HH-13)', async () => {
  const f = await family()
  const owners = { [f.wallet]: null }
  const [a, r] = await Promise.all([f.archive(f.asAsha), f.archive(f.asRavi)])
  const statuses = (await Promise.all([f.leave(f.asAsha, { digest: a.body.digest, owners: {} }), f.leave(f.asRavi, { digest: r.body.digest, owners })])).map((x) => x.status)
  expect(statuses.sort()).toEqual([200, 409])
  expect(await f.db.selectFrom('member').select('id').where('role', '=', 'full').where('left_at', 'is', null).execute()).toHaveLength(1)
})
