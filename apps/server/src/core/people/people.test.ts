import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'

type As = ReturnType<Awaited<ReturnType<typeof startSignedIn>>['join']> extends Promise<infer A> ? A : never
const send = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

/** Asha (Full), Ravi (Full) and Kavi (Limited), and helpers to speak as each. */
async function family() {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  const call = async (as: As, path: string, init?: RequestInit) => {
    const res = await s.app.request(path, as(init))
    return { status: res.status, body: (await res.json().catch(() => null)) as any }
  }
  const personOf = async (as: As): Promise<string> => (await call(as, '/api/me')).body.member.personId
  const ids = { asha: await personOf(s.signedIn), ravi: await personOf(asRavi), kavi: await personOf(asKavi) }
  /** Adds a Dependent as Asha, with Asha as Guardian unless `guardians` says otherwise. */
  const dependent = async (guardians = [ids.asha], as: As = s.signedIn) =>
    call(as, '/api/people', send('POST', { name: 'Mira Example', dateOfBirth: '2015-06-01', relationship: 'daughter', guardians }))
  /** Adds a Private cash Account owned by `ownerId`, as `as`. */
  const privateAccount = (as: As, ownerId: string) =>
    call(as, '/api/finance/accounts', send('POST', { name: 'Made-up savings jar', kind: 'cash', currency: 'INR', ownerId, private: true, balanceMinor: 100 }))
  const accountNames = async (as: As) => (await call(as, '/api/finance/accounts')).body.accounts.map((a: { name: string }) => a.name)
  return { ...s, asAsha: s.signedIn, asRavi, asKavi, call, ids, dependent, privateAccount, accountNames }
}

test('a Full Member adds a Dependent, with a name, a date of birth, a relationship and a Guardian (HH-17, HH-18)', async () => {
  const f = await family()
  const added = await f.dependent()
  expect(added.status).toBe(201)

  const { people } = (await f.call(f.asRavi, '/api/people')).body
  expect(people.find((p: any) => p.id === added.body.id)).toEqual({
    id: added.body.id,
    name: 'Mira Example',
    dateOfBirth: '2015-06-01',
    relationship: 'daughter',
    email: null,
    role: null,
    guardians: [f.ids.asha],
  })
})

test('a Dependent needs at least one Guardian, and every Guardian is a Full Member (HH-18)', async () => {
  const f = await family()
  expect((await f.dependent([])).status).toBe(400)
  expect((await f.dependent([f.ids.kavi])).status).toBe(400)
  expect((await f.dependent(['made-up-person'])).status).toBe(400)
  expect((await f.call(f.asAsha, '/api/people')).body.people).toHaveLength(3)
})

test('a Limited Member cannot add a Dependent (HH-30)', async () => {
  const f = await family()
  expect((await f.dependent([f.ids.asha], f.asKavi)).status).toBe(403)
})

test("a Guardian sees their Dependent's Private record; a Member who is not a Guardian does not (acceptance 6)", async () => {
  const f = await family()
  const mira = (await f.dependent()).body.id
  expect((await f.privateAccount(f.asAsha, mira)).status).toBe(201)

  expect(await f.accountNames(f.asAsha)).toEqual(['Made-up savings jar'])
  expect(await f.accountNames(f.asRavi)).toEqual([])
})
