import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'

const HOUR = 60 * 60_000
const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const ravi = { name: 'Ravi Example', email: 'ravi@example.test', password: 'made-up correct staple' }

/** A set-up server with a clock, and helpers that speak to the invite endpoints as the first Member or as a stranger. */
async function start() {
  const clock = { now: Date.parse('2026-01-01T00:00:00Z') }
  const s = await startSignedIn(() => clock.now)
  const invite = async (choice: object = { role: 'full' }) => {
    const res = await s.app.request('/api/invites', s.signedIn(json({ server: 'https://almirah.example.ts.net', ...choice })))
    const body: { id: string; link: string; qr: string; expiresAt: string } = await res.json()
    return { ...body, token: new URL(body.link).searchParams.get('token')! }
  }
  const accept = (token: string | undefined, fields = ravi) => s.app.request('/api/invites/accept', json({ token, ...fields }))
  const get = async (path: string) => (await s.app.request(path, s.signedIn())).json() as Promise<any>
  return { ...s, clock, invite, accept, get }
}

test('an invite chooses the role the person joins as (HH-14)', async () => {
  const s = await start()
  expect((await s.accept((await s.invite({ role: 'limited' })).token)).status).toBe(201)
  const { people } = await s.get('/api/people')
  expect(people.map((p: any) => [p.name, p.role])).toEqual([
    ['Asha Example', 'full'],
    ['Ravi Example', 'limited'],
  ])
})

test('an invite with no role, or one that is neither Full nor Limited, is refused (HH-14)', async () => {
  const s = await start()
  for (const choice of [{}, { role: 'admin' }]) {
    expect((await s.app.request('/api/invites', s.signedIn(json({ server: 'https://almirah.example.ts.net', ...choice })))).status).toBe(400)
  }
  expect((await s.get('/api/invites')).invites).toEqual([])
})

test('a Member creates an invite as a QR code and a link carrying the server URL, a token and the public key (HH-14)', async () => {
  const s = await start()
  const invite = await s.invite()
  const link = new URL(invite.link)
  expect(link.origin + link.pathname).toBe('https://almirah.example.ts.net/invite')
  expect(invite.token).toMatch(/^[0-9a-f]{32}$/)
  expect(link.searchParams.get('key')).toMatch(/^[\w-]{40,}$/)
  expect(invite.qr).toMatch(/^data:image\/png;base64,/)
  expect(invite.expiresAt).toBe('2026-01-02T00:00:00.000Z')
  expect((await s.invite()).token).not.toBe(invite.token)
})

test('nobody creates, lists or cancels an invite without signing in (HH-29)', async () => {
  const s = await start()
  const { id } = await s.invite()
  expect((await s.app.request('/api/invites', json({}))).status).toBe(401)
  expect((await s.app.request('/api/invites')).status).toBe(401)
  expect((await s.app.request(`/api/invites/${id}`, { method: 'DELETE' })).status).toBe(401)
  expect((await s.app.request('/api/people')).status).toBe(401)
})

test('accepting an invite creates a Person and a Member who signs in with their own password (HH-15)', async () => {
  const s = await start()
  const { token } = await s.invite()
  expect((await s.accept(token)).status).toBe(201)

  const signIn = await s.app.request('http://almirah.example.test/api/auth/sign-in/email', {
    ...json({ email: ravi.email, password: ravi.password }),
    headers: { 'content-type': 'application/json', origin: 'http://almirah.example.test' },
  })
  expect(signIn.status).toBe(200)
  const { people } = await s.get('/api/people')
  expect(people.map((p: any) => [p.name, p.email, p.role])).toEqual([
    ['Asha Example', 'asha@example.test', 'full'],
    ['Ravi Example', 'ravi@example.test', 'full'],
  ])
  // Once used, it is no longer an open invite.
  expect((await s.get('/api/invites')).invites).toEqual([])
})

test('an invite works once: a second use fails (HH-14, acceptance 4)', async () => {
  const s = await start()
  const { token } = await s.invite()
  expect((await s.accept(token)).status).toBe(201)
  const again = await s.accept(token, { name: 'Meera Example', email: 'meera@example.test', password: ravi.password })
  expect(again.status).toBe(403)
  expect((await s.get('/api/people')).people).toHaveLength(2)
})

test('an invite cannot be used after 24 hours (HH-14, acceptance 4)', async () => {
  const s = await start()
  const late = await s.invite()
  const inTime = await s.invite()
  expect((await s.get('/api/invites')).invites).toHaveLength(2)
  s.clock.now += 24 * HOUR - 1000
  expect((await s.accept(inTime.token)).status).toBe(201)
  s.clock.now += 1000
  expect((await s.accept(late.token, { ...ravi, email: 'meera@example.test' })).status).toBe(403)
  expect((await s.get('/api/invites')).invites).toEqual([])
  expect((await s.get('/api/people')).people).toHaveLength(2)
})

test('a token that was never issued is refused', async () => {
  const s = await start()
  await s.invite()
  expect((await s.accept('0'.repeat(32))).status).toBe(403)
  expect((await s.accept(undefined)).status).toBe(403)
})

test('a Member cancels an unused invite, and it then stops working (HH-16)', async () => {
  const s = await start()
  const invite = await s.invite()
  const cancel = () => s.app.request(`/api/invites/${invite.id}`, s.signedIn({ method: 'DELETE' }))
  expect((await cancel()).status).toBe(204)
  expect((await s.get('/api/invites')).invites).toEqual([])
  expect((await s.accept(invite.token)).status).toBe(403)
  expect((await cancel()).status).toBe(404)
})

test('a used invite cannot be cancelled (HH-16)', async () => {
  const s = await start()
  const invite = await s.invite()
  await s.accept(invite.token)
  expect((await s.app.request(`/api/invites/${invite.id}`, s.signedIn({ method: 'DELETE' }))).status).toBe(404)
})

test('a refused accept leaves the invite usable: short password, bad email, or an email already taken (HH-7, HH-15)', async () => {
  const s = await start()
  const { token } = await s.invite()
  expect((await s.accept(token, { ...ravi, password: 'too short' })).status).toBe(400)
  expect((await s.accept(token, { ...ravi, email: 'not an email' })).status).toBe(400)
  expect((await s.accept(token, { ...ravi, email: 'Asha@example.test' })).status).toBe(409)
  expect((await s.accept(token)).status).toBe(201)
})

test('the list of open invites never carries a token (HH-14)', async () => {
  const s = await start()
  const { token, id, expiresAt } = await s.invite()
  const res = await s.app.request('/api/invites', s.signedIn())
  const text = await res.text()
  expect(JSON.parse(text)).toEqual({ invites: [{ id, expiresAt }] })
  expect(text).not.toContain(token)
})

test('an invite is refused, and nothing is saved, unless the server address is an http or https origin (HH-14)', async () => {
  const s = await start()
  for (const server of ['mailto:asha@example.test', 'almirah:', 'data:text/plain,made-up', 'ftp://almirah.example.test', 'not an address']) {
    const res = await s.app.request('/api/invites', s.signedIn(json({ role: 'full', server })))
    expect(res.status, server).toBe(400)
  }
  expect((await s.get('/api/invites')).invites).toEqual([])
})

test('with PUBLIC_URL set, an invite link is built from it, whatever address the inviting device sent (HH-14, OPS-6)', async () => {
  const s = await startSignedIn(undefined, undefined, 'https://almirah.example.ts.net')
  const res = await s.app.request('/api/invites', s.signedIn(json({ role: 'full', server: 'http://10.0.0.5:8080' })))
  const { link }: { link: string } = await res.json()
  expect(new URL(link).origin).toBe('https://almirah.example.ts.net')
})

test('when the QR code cannot be made, even for a valid https address, no invite is saved (HH-14)', async () => {
  const s = await start()
  // A valid origin, but too long for any QR code to hold.
  const server = `https://${Array.from({ length: 300 }, () => 'made-up-part').join('.')}.example.test`
  const res = await s.app.request('/api/invites', s.signedIn(json({ role: 'full', server })))
  expect(res.status).toBe(500)
  expect((await s.get('/api/invites')).invites).toEqual([])
})

test('an invite for a Limited Member carries their Guardians, who must be Full Members (HH-14)', async () => {
  const s = await start()
  const asha = (await s.get('/api/me')).member.personId
  expect((await s.app.request('/api/invites', s.signedIn(json({ server: 'https://almirah.example.ts.net', role: 'limited', guardians: ['made-up-person'] })))).status).toBe(400)
  expect((await s.app.request('/api/invites', s.signedIn(json({ server: 'https://almirah.example.ts.net', role: 'full', guardians: [asha] })))).status).toBe(400)

  await s.accept((await s.invite({ role: 'limited', guardians: [asha] })).token)
  const ravi = (await s.get('/api/people')).people.find((p: any) => p.email === 'ravi@example.test')
  expect(ravi).toMatchObject({ role: 'limited', guardians: [asha] })
})

test('an invite bound to a Dependent gives that Person a login, keeping their records and Guardians (HH-20)', async () => {
  const s = await start()
  const asha = (await s.get('/api/me')).member.personId
  const mira: string = (await (await s.app.request('/api/people', s.signedIn(json({ name: 'Mira Example', guardians: [asha] })))).json()).id

  await s.accept((await s.invite({ role: 'limited', personId: mira })).token, { ...ravi, name: 'Mira Example', email: 'mira@example.test' })
  const people = (await s.get('/api/people')).people
  expect(people).toHaveLength(2)
  expect(people.find((p: any) => p.id === mira)).toMatchObject({ email: 'mira@example.test', role: 'limited', guardians: [asha] })
  // Once she has a login, no second invite can be bound to her.
  expect((await s.app.request('/api/invites', s.signedIn(json({ server: 'https://almirah.example.ts.net', role: 'limited', personId: mira })))).status).toBe(400)
})

test('a Dependent who joins as a Full Member has no Guardians from then on (HH-20)', async () => {
  const s = await start()
  const asha = (await s.get('/api/me')).member.personId
  const mira: string = (await (await s.app.request('/api/people', s.signedIn(json({ name: 'Mira Example', guardians: [asha] })))).json()).id
  await s.accept((await s.invite({ role: 'full', personId: mira })).token, { ...ravi, email: 'mira@example.test' })
  expect((await s.get('/api/people')).people.find((p: any) => p.id === mira)).toMatchObject({ role: 'full', guardians: [] })
})

test('an invite whose Guardian is no longer a Full Member is refused when used, and asks for a new one (HH-18)', async () => {
  const s = await start()
  const asRavi = await s.join()
  const ravisPerson: string = (await (await s.app.request('/api/me', asRavi())).json()).member.personId
  const { token } = await s.invite({ role: 'limited', guardians: [ravisPerson] })
  await s.app.request(`/api/members/${ravisPerson}/role`, asRavi({ method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'limited' }) }))

  const res = await s.accept(token, { ...ravi, name: 'Kavi Example', email: 'kavi@example.test' })
  expect(res.status).toBe(409)
  expect((await res.json()).error).toMatch(/new invite/)
  expect((await s.get('/api/people')).people.map((p: any) => p.email)).not.toContain('kavi@example.test')
})

test('a second invite bound to a Dependent who already joined says she has a login (HH-20)', async () => {
  const s = await start()
  const asha = (await s.get('/api/me')).member.personId
  const mira: string = (await (await s.app.request('/api/people', s.signedIn(json({ name: 'Mira Example', guardians: [asha] })))).json()).id
  const first = await s.invite({ role: 'limited', personId: mira })
  const second = await s.invite({ role: 'limited', personId: mira })
  expect((await s.accept(first.token, { ...ravi, name: 'Mira Example', email: 'mira@example.test' })).status).toBe(201)

  const res = await s.accept(second.token, { ...ravi, name: 'Mira Example', email: 'mira.other@example.test' })
  expect(res.status).toBe(409)
  expect((await res.json()).error).toBe('Mira Example already has a login. Ask for a new invite if you need one.')
})
