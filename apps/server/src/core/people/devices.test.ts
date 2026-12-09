import { expect, test } from 'vitest'
import { startSignedIn } from '../../test-support.ts'

const password = 'made-up horse battery'
const iPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'

/** Signs the first Member in on another device and returns that device's cookie. */
async function signInOn(app: Awaited<ReturnType<typeof startSignedIn>>['app'], userAgent: string) {
  const res = await app.request('/api/auth/sign-in/email', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': userAgent },
    body: JSON.stringify({ email: 'asha@example.test', password }),
  })
  expect(res.status).toBe(200)
  return res.headers.get('set-cookie')!.split(';')[0]!
}

test('a Member lists their devices, with this one marked (HH-10)', async () => {
  const s = await startSignedIn()
  await signInOn(s.app, iPhone)
  const res = await s.app.request('/api/devices', s.signedIn())
  expect(res.status).toBe(200)
  const { devices } = (await res.json()) as { devices: { id: string; name: string; current: boolean; lastSeenAt: string }[] }
  expect(devices).toHaveLength(2)
  expect(devices.map((d) => d.name)).toContain('Safari on iPhone')
  expect(devices.filter((d) => d.current)).toHaveLength(1)
  expect(devices.find((d) => d.current)!.name).not.toBe('Safari on iPhone')
  expect(Number.isNaN(Date.parse(devices[0]!.lastSeenAt))).toBe(false)
  // The session token is what signs a device in: it is never sent out.
  expect(JSON.stringify(devices)).not.toContain('token')
})

test('the devices list needs a session', async () => {
  const s = await startSignedIn()
  expect((await s.app.request('/api/devices')).status).toBe(401)
  expect((await s.app.request('/api/devices/anything', { method: 'DELETE' })).status).toBe(401)
})

test("a revoked device's next request is rejected, and the others stay signed in (HH-10, acceptance 9)", async () => {
  const s = await startSignedIn()
  const phone = await signInOn(s.app, iPhone)
  expect((await s.app.request('/api/me', { headers: { cookie: phone } })).status).toBe(200)

  const { devices } = (await (await s.app.request('/api/devices', s.signedIn())).json()) as { devices: { id: string; current: boolean }[] }
  const res = await s.app.request(`/api/devices/${devices.find((d) => !d.current)!.id}`, s.signedIn({ method: 'DELETE' }))
  expect(res.status).toBe(204)

  expect((await s.app.request('/api/me', { headers: { cookie: phone } })).status).toBe(401)
  expect((await s.app.request('/api/me', s.signedIn())).status).toBe(200)
})

test("a Member cannot revoke another Member's device (HH-10)", async () => {
  const s = await startSignedIn()
  // A second Member, made the way setup makes the first.
  await s.db.insertInto('person').values({ id: 'p2', name: 'Ravi Example' }).execute()
  await s.db
    .insertInto('member')
    .values({ id: 'm2', name: 'Ravi Example', email: 'ravi@example.test', emailVerified: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01', personId: 'p2', role: 'full' })
    .execute()
  await s.db
    .insertInto('session')
    .values({ id: 's2', token: 'made-up', userId: 'm2', expiresAt: '2099-01-01T00:00:00.000Z', createdAt: '2026-01-01', updatedAt: '2026-01-01' })
    .execute()

  expect((await s.app.request('/api/devices/s2', s.signedIn({ method: 'DELETE' }))).status).toBe(404)
  expect(await s.db.selectFrom('session').select('id').where('id', '=', 's2').execute()).toHaveLength(1)
  const { devices } = (await (await s.app.request('/api/devices', s.signedIn())).json()) as { devices: unknown[] }
  expect(devices).toHaveLength(1)
})
