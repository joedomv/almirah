import type { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'

type As = (init?: RequestInit) => RequestInit
const send = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function family() {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const call = async (as: As, path: string, init?: RequestInit) => {
    const res = await s.app.request(path, as(init))
    return { status: res.status, headers: res.headers, body: (await res.json().catch(() => null)) as any }
  }
  const ravi: string = (await call(asRavi, '/api/me')).body.member.personId
  const account = (as: As, name: string, isPrivate: boolean) =>
    call(as, '/api/finance/accounts', send('POST', { name, kind: 'cash', currency: 'INR', ownerId: ravi, private: isPrivate, balanceMinor: 100 }))
  const leave = (as: As) => call(as, '/api/members/me/leave', { method: 'POST' })
  const signIn = () =>
    s.app.request('http://almirah.example.test/api/auth/sign-in/email', {
      ...send('POST', { email: 'ravi@example.test', password: 'made-up correct staple' }),
      headers: { 'content-type': 'application/json', origin: 'http://almirah.example.test' },
    })
  return { ...s, asAsha: s.signedIn, asRavi, call, ravi, account, leave, signIn }
}

test('a Member who leaves gets their Private records as one archive, then they are deleted; the rest stays (HH-28)', async () => {
  const f = await family()
  const kept = (await f.account(f.asRavi, 'Made-up shared wallet', false)).body.id
  const gone = (await f.account(f.asRavi, 'Made-up private jar', true)).body.id

  const left = await f.leave(f.asRavi)
  expect(left.status).toBe(200)
  expect(left.headers.get('content-disposition')).toMatch(/^attachment; filename="almirah-private-records-.+\.json"$/)
  expect(left.body.records.account.map((a: any) => a.id)).toEqual([gone])
  expect(left.body.records.balance_snapshot).toEqual([expect.objectContaining({ account_id: gone, amount_minor: 100 })])

  const db: Kysely<any> = f.db // Finance's tables are not in the core's types
  const ids = async (table: string, column: string) => (await db.selectFrom(table).select(column).execute()).map((row: any) => row[column])
  expect(await ids('account', 'id')).toEqual([kept])
  expect(await ids('balance_snapshot', 'account_id')).toEqual([kept])
  expect((await f.call(f.asAsha, '/api/finance/accounts')).body.accounts.map((a: any) => a.name)).toEqual(['Made-up shared wallet'])
})

test('a Member who leaves is signed out everywhere and cannot sign in again; their Person stays (HH-27)', async () => {
  const f = await family()
  expect((await f.leave(f.asRavi)).status).toBe(200)

  expect((await f.call(f.asRavi, '/api/me')).status).toBe(401)
  expect((await f.signIn()).status).toBe(401)
  const person = (await f.call(f.asAsha, '/api/people')).body.people.find((p: any) => p.id === f.ravi)
  expect(person).toMatchObject({ name: 'Ravi Example', left: true })
  // Nobody can hand them a way back in.
  expect((await f.call(f.asAsha, '/api/reset-links', send('POST', { email: 'ravi@example.test' }))).status).toBe(404)
  expect((await f.signIn()).status).toBe(401)
})

test('the last Full Member cannot leave (HH-13)', async () => {
  const f = await family()
  expect((await f.leave(f.asRavi)).status).toBe(200)
  expect((await f.leave(f.asAsha)).status).toBe(409)
  expect((await f.call(f.asAsha, '/api/me')).status).toBe(200)
})
