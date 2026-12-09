import { expect, test } from 'vitest'
import { startFresh, startSignedIn } from '../../test-support.ts'
import { anyone } from './roles.ts'

test('an endpoint added without a role declaration refuses every request, and never runs (HH-32, acceptance 14)', async () => {
  // Routes can be added only before the first request, so this is a server nobody has set up; the check does not depend on who asks.
  const { app } = await startFresh()
  let ran = false
  app.get('/api/made-up-undeclared', (c) => {
    ran = true
    return c.text('ran')
  })
  app.post('/api/made-up-declared', anyone, (c) => c.text('ran'))

  expect((await app.request('/api/made-up-undeclared')).status).toBe(403)
  expect(ran).toBe(false)
  expect((await app.request('/api/made-up-declared', { method: 'POST' })).status).toBe(200)
  // A path nothing answers is still a plain 404.
  expect((await app.request('/api/made-up-missing')).status).toBe(404)
})

// What a Limited Member may change: only their own things (HH-30). Every other route that changes something is shared.
const ownThings: Record<string, string> = {
  'POST /api/finance/accounts': 'their own Accounts; the visibility rule refuses any other (HH-23a)',
  'PATCH /api/finance/accounts/:id': 'their own Accounts; the visibility rule refuses any other (HH-23a)',
  'DELETE /api/devices/:id': 'their own devices (HH-10)',
  'POST /api/members/me/leave': 'their own login (HH-27)',
  'POST /api/auth/*': 'their own sign-in, passkeys and TOTP',
  'POST /setup': 'closed once a Member exists (HH-5)',
  'ALL /setup': 'closed once a Member exists (HH-5)',
  'POST /reset-password': 'needs a reset link, which only a Full Member makes (HH-12)',
  'POST /api/invites/accept': 'needs an invite, which only a Full Member makes (HH-14)',
}

test("a Limited Member's request to every endpoint that changes something shared is refused (HH-30, acceptance 12)", async () => {
  const s = await startSignedIn()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  const changes = [...new Set(s.app.routes.filter((r) => r.method !== 'GET' && !(r.method === 'ALL' && r.path.endsWith('*'))).map((r) => `${r.method} ${r.path}`))]
  const shared = changes.filter((route) => !(route in ownThings))
  // The routes this walk must meet, so an empty walk cannot pass.
  expect(shared).toEqual(
    expect.arrayContaining(['POST /api/invites', 'DELETE /api/invites/:id', 'POST /api/reset-links', 'PUT /api/secrets/:name', 'POST /api/people', 'PATCH /api/people/:id', 'PUT /api/people/:id/guardians', 'PATCH /api/members/:id/role']),
  )
  for (const route of shared) {
    const [method = '', path = ''] = route.split(' ')
    const res = await s.app.request(path.replace(/:\w+/g, 'made-up'), asKavi({ method, headers: { 'content-type': 'application/json' }, body: '{}' }))
    expect(res.status, route).toBe(403)
  }
  // Reads of what only a Full Member manages are refused too.
  for (const path of ['/api/invites', '/api/secrets']) expect((await s.app.request(path, asKavi())).status, path).toBe(403)
})
