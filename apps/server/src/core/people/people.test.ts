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
    left: false,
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

test('a Full Member changes a Dependent\'s Guardians, and the new Guardian is the one who sees their Private records (HH-19)', async () => {
  const f = await family()
  const mira = (await f.dependent()).body.id
  await f.privateAccount(f.asAsha, mira)
  const set = (guardians: string[], as: As = f.asAsha, id = mira) => f.call(as, `/api/people/${id}/guardians`, send('PUT', { guardians }))

  expect((await set([f.ids.ravi])).status).toBe(200)
  expect((await f.call(f.asAsha, '/api/people')).body.people.find((p: any) => p.id === mira).guardians).toEqual([f.ids.ravi])
  expect(await f.accountNames(f.asRavi)).toEqual(['Made-up savings jar'])
  expect(await f.accountNames(f.asAsha)).toEqual([])

  // A Dependent always has one; a Guardian is a Full Member; only a Full Member changes them.
  expect((await set([])).status).toBe(400)
  expect((await set([f.ids.kavi])).status).toBe(400)
  expect((await set([f.ids.asha], f.asKavi)).status).toBe(403)
  // A Limited Member may have Guardians, or none; a Full Member has none.
  expect((await set([f.ids.asha], f.asAsha, f.ids.kavi)).status).toBe(200)
  expect((await set([], f.asAsha, f.ids.kavi)).status).toBe(200)
  expect((await set([f.ids.asha], f.asAsha, f.ids.ravi)).status).toBe(400)
  expect((await set([f.ids.asha], f.asAsha, 'made-up-person')).status).toBe(404)
})

test('a Full Member changes a Person\'s name, date of birth and relationship; a Limited Member cannot (HH-17, HH-30)', async () => {
  const f = await family()
  const mira = (await f.dependent()).body.id
  const patch = (as: As, body: unknown) => f.call(as, `/api/people/${mira}`, send('PATCH', body))

  expect((await patch(f.asAsha, { name: 'Mira R. Example', dateOfBirth: null, relationship: 'niece' })).status).toBe(200)
  expect((await f.call(f.asAsha, '/api/people')).body.people.find((p: any) => p.id === mira)).toMatchObject({ name: 'Mira R. Example', dateOfBirth: null, relationship: 'niece' })
  expect((await patch(f.asAsha, { dateOfBirth: 'soon' })).status).toBe(400)
  expect((await patch(f.asKavi, { name: 'Made-up' })).status).toBe(403)
})

test('a Limited Member is shown who their Guardians are (HH-19)', async () => {
  const f = await family()
  await f.call(f.asAsha, `/api/people/${f.ids.kavi}/guardians`, send('PUT', { guardians: [f.ids.asha] }))
  expect((await f.call(f.asKavi, '/api/me')).body.member.guardians).toEqual(['Asha Example'])
  expect((await f.call(f.asRavi, '/api/me')).body.member.guardians).toEqual([])
})

test("a Limited Member's list of People carries no id of their Guardians: only /api/me names them (HH-19)", async () => {
  const f = await family()
  await f.call(f.asAsha, `/api/people/${f.ids.kavi}/guardians`, send('PUT', { guardians: [f.ids.asha] }))
  const raw = await (await f.app.request('/api/people', f.asKavi())).text()
  expect(JSON.parse(raw).people).toEqual([expect.objectContaining({ id: f.ids.kavi, guardians: [] })])
  expect(raw).not.toContain(f.ids.asha)
})

test("a Limited Member's answers are the same whether or not anyone else has an Account: \"As visible to you\" is fixed by the role (APP-10, HH-30)", async () => {
  const f = await family()
  const answers = async () => Promise.all(['/api/finance/accounts', '/api/finance/net-worth'].map(async (path) => (await f.app.request(path, f.asKavi())).text()))
  const before = await answers()
  await f.call(f.asAsha, '/api/finance/accounts', send('POST', { name: 'Made-up joint savings', kind: 'savings', currency: 'INR', ownerId: null, balanceMinor: 100 }))
  expect(await answers()).toEqual(before)
  expect(JSON.parse(before[1]!).asVisibleToYou).toBe(true)
})
