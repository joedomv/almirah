import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'

type As = (init?: RequestInit) => RequestInit
const send = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function family() {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const call = async (as: As, path: string, init?: RequestInit) => {
    const res = await s.app.request(path, as(init))
    return { status: res.status, body: (await res.json().catch(() => null)) as any }
  }
  const personOf = async (as: As): Promise<string> => (await call(as, '/api/me')).body.member.personId
  const ids = { asha: await personOf(s.signedIn), ravi: await personOf(asRavi) }
  const role = (as: As, personId: string, to: string) => call(as, `/api/members/${personId}/role`, send('PATCH', { role: to }))
  const roleOf = async (personId: string) => (await call(s.signedIn, '/api/people')).body.people.find((p: any) => p.id === personId)?.role
  return { ...s, asAsha: s.signedIn, asRavi, call, ids, role, roleOf }
}

test('a Full Member cannot lower another Full Member\'s role, and the last Full Member cannot lower their own (HH-31, acceptance 13)', async () => {
  const f = await family()
  expect((await f.role(f.asAsha, f.ids.ravi, 'limited')).status).toBe(403)
  expect(await f.roleOf(f.ids.ravi)).toBe('full')

  expect((await f.role(f.asRavi, f.ids.ravi, 'limited')).status).toBe(200)
  expect(await f.roleOf(f.ids.ravi)).toBe('limited')

  expect((await f.role(f.asAsha, f.ids.asha, 'limited')).status).toBe(409)
  expect(await f.roleOf(f.ids.asha)).toBe('full')
})

test('a Full Member raises a Limited Member to Full; a Limited Member cannot raise anyone (HH-31)', async () => {
  const f = await family()
  const asKavi = await f.join('Kavi Example', 'kavi@example.test', 'limited')
  const kavi: string = (await f.call(asKavi, '/api/me')).body.member.personId
  expect((await f.role(asKavi, kavi, 'full')).status).toBe(403)
  expect((await f.role(f.asAsha, kavi, 'full')).status).toBe(200)
  expect(await f.roleOf(kavi)).toBe('full')
  expect((await f.role(f.asAsha, 'made-up-person', 'full')).status).toBe(404)
  expect((await f.role(f.asAsha, kavi, 'admin')).status).toBe(400)
})

test("after a Limited Member becomes Full, their former Guardian no longer sees their Private records; before, they did (HH-20, acceptance 7)", async () => {
  const f = await family()
  const asKavi = await f.join('Kavi Example', 'kavi@example.test', 'limited')
  const kavi: string = (await f.call(asKavi, '/api/me')).body.member.personId
  await f.call(f.asAsha, `/api/people/${kavi}/guardians`, send('PUT', { guardians: [f.ids.asha] }))
  const made = await f.call(asKavi, '/api/finance/accounts', send('POST', { name: 'Made-up pocket money', kind: 'cash', currency: 'INR', ownerId: kavi, private: true, balanceMinor: 100 }))
  expect(made.status).toBe(201)
  const ashaSees = async () => (await f.call(f.asAsha, '/api/finance/accounts')).body.accounts.map((a: { name: string }) => a.name)

  expect(await ashaSees()).toEqual(['Made-up pocket money'])
  await f.role(f.asRavi, kavi, 'full')
  expect(await ashaSees()).toEqual([])
  expect((await f.call(asKavi, '/api/finance/accounts')).body.accounts.map((a: { name: string }) => a.name)).toEqual(['Made-up pocket money'])
  expect((await f.call(f.asAsha, '/api/people')).body.people.find((p: any) => p.id === kavi).guardians).toEqual([])
})

test('a Full Member who is the only Guardian of a Dependent cannot lower their own role (HH-19)', async () => {
  const f = await family()
  await f.call(f.asRavi, '/api/people', send('POST', { name: 'Mira Example', guardians: [f.ids.ravi] }))
  expect((await f.role(f.asRavi, f.ids.ravi, 'limited')).status).toBe(409)
})
