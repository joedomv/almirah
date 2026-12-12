import { expect, test } from 'vitest'
import { startFresh, startSignedIn } from '../../test-support.ts'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAuth } from './auth.ts'
import { anyone, signInEndpoints } from './roles.ts'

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
  'POST /api/finance/holdings/opening': 'an opening position on their own Accounts; the visibility rule refuses any other (HLD-7)',
  'POST /api/finance/investments/review/:id': 'their own Review items: which ticker a company in their own email is (HLD-7)',
  'POST /api/finance/holdings/:id/confirm': 'their word on Holdings in their own Accounts; the visibility rule refuses any other (review finding 3)',
  'PUT /api/finance/holdings/:id/cost': 'a cost for Holdings in their own Accounts; the visibility rule refuses any other (HLD-17)',
  'POST /api/finance/accounts/:id/snapshots': 'a value for their own Accounts; the visibility rule refuses any other (TXN-39)',
  'PATCH /api/finance/accounts/:id/snapshots/:snapshotId': 'a value they entered on their own Accounts (review finding 13)',
  'DELETE /api/finance/accounts/:id/snapshots/:snapshotId': 'a value they entered on their own Accounts (review finding 13)',
  'POST /api/finance/accounts/:id/confirm': 'an Account proposed from their own inbox (TXN-8)',
  'POST /api/finance/review/:id': 'a Review item meant for them, about their own Capture (APP-12)',
  'POST /api/finance/statements/review/:id': 'a Review item held for them, about a statement of their own (HLD-10)',
  'PATCH /api/finance/transactions/:id': 'Transactions of their own Accounts; the visibility rule refuses any other (TXN-14)',
  'POST /api/finance/transfers': 'Transactions of their own Accounts; the visibility rule refuses any other (TXN-20)',
  'DELETE /api/finance/transfers/:id': 'a Transfer between their own Accounts; the visibility rule refuses any other (TXN-20)',
  'POST /api/finance/transactions/:id/unmerge': 'Transactions of their own Accounts; the visibility rule refuses any other (TXN-15)',
  'POST /api/finance/bills': 'Bills of their own Accounts; the visibility rule refuses any other (CAT-21)',
  'PATCH /api/finance/bills/:id': 'Bills of their own Accounts; the visibility rule refuses any other (CAT-21)',
  'DELETE /api/finance/bills/:id': 'Bills of their own Accounts; the visibility rule refuses any other (CAT-21)',
  'POST /api/finance/bills/suggestions/:id/confirm': 'Bill suggestions about their own Accounts (CAT-19)',
  'POST /api/finance/bills/suggestions/:id/dismiss': 'Bill suggestions about their own Accounts (CAT-19)',
  'PATCH /api/finance/cycles/:id': 'Cycles of their own Accounts\' Bills (CAT-26)',
  'DELETE /api/review/:id': 'a Review item meant for them, about their own Capture (APP-12)',
  'POST /api/sources/discovered/:id': 'a suggested sender held for them; Track itself answers 403 to a Limited Member (CAP-27, CAP-33)',
  'DELETE /api/devices/:id': 'their own devices (HH-10)',
  'POST /api/documents': 'their own Documents, which they own as they upload them (CAP-29)',
  'POST /api/documents/passwords': 'their own PDF passwords, for their own locked PDFs (HH-30, CAP-31)',
  'PUT /api/documents/:id/pin': 'their own pin, of a Document they see, held for them alone (APP-21)',
  'DELETE /api/documents/:id/pin': 'their own pin, held for them alone (APP-21)',
  'DELETE /api/finance/accounts/:id/always/:alwaysId': 'their own say that their statements go on an Account by themselves, held for them alone (TXN-25)',
  'POST /api/members/me/leave': 'their own login (HH-27)',
  'POST /api/sources/gmail/connect': 'their own Gmail (CAP-1, CAP-33)',
  'DELETE /api/sources/gmail': 'their own Gmail (CAP-3)',
  'POST /api/sources/gmail/confirm': 'their own Gmail, waiting for them (CAP-1)',
  'DELETE /api/sources/gmail/pending': 'their own Gmail, waiting for them (CAP-1)',
  'POST /api/sources/indmoney/connect': 'their own INDmoney (HH-30, HLD-23)',
  'POST /api/sources/indmoney/confirm': 'their own INDmoney, waiting for them (HLD-23)',
  'DELETE /api/sources/indmoney/pending': 'their own INDmoney, waiting for them (HLD-23)',
  'DELETE /api/sources/indmoney': 'their own INDmoney (HLD-23)',
  'POST /api/finance/cross-checks/:id': 'their own Cross-check finding, held for them (HLD-28)',
  'POST /api/auth/*': 'their own sign-in, passkeys and TOTP',
  'POST /setup': 'closed once a Member exists (HH-5)',
  'ALL /setup': 'closed once a Member exists (HH-5)',
  'POST /reset-password': 'needs a reset link, which only a Full Member makes (HH-12)',
  'POST /api/invites/accept': 'needs an invite, which only a Full Member makes (HH-14)',
  'POST /api/ask': 'their own questions, answered from what they see (ASK-1, ASK-7)',
  'PUT /api/ask/ai': 'their own AI switch (ASK-17)',
  'DELETE /api/ask/conversations/:id': 'their own conversations (ASK-18)',
  'DELETE /api/ask/conversations': 'their own conversations (ASK-18)',
  'PATCH /api/onboarding': 'their own "Get started" card (APP-25)',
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

test("the web app's fallback never authorizes an /api route, even one added after it (HH-32)", async () => {
  const { app } = await startFresh({ clientDir: mkdtempSync(join(tmpdir(), 'almirah-web-')) })
  let ran = false
  app.get('/api/made-up-after-the-web-app', (c) => {
    ran = true
    return c.text('ran')
  })
  expect((await app.request('/api/made-up-after-the-web-app')).status).toBeGreaterThanOrEqual(400)
  expect(ran).toBe(false)
})

test('of the sign-in endpoints, only those the app uses are reachable, each with the access it needs (HH-32)', async () => {
  const s = await startSignedIn()
  const origin = 'http://almirah.example.test'
  const post = (path: string, headers: Record<string, string> = {}) =>
    s.app.request(`${origin}/api/auth${path}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', origin }, body: '{}' })
  const reachable = Object.values((await createAuth(s.db, s.secrets)).api).flatMap((endpoint) => ('path' in endpoint && endpoint.path ? [endpoint.path] : []))
  for (const path of reachable) {
    const access = signInEndpoints[path]
    const res = await post(path.replace(/:\w+/g, 'made-up'))
    if (!access) expect(res.status, `${path} is not on the list, so it is refused`).toBe(404)
    if (access === 'member') expect(res.status, `${path} needs a signed-in Member`).toBe(401)
  }
  // Refused even to a signed-in Full Member: changing the name here would part it from their Person.
  expect((await post('/update-user', s.signedIn().headers)).status).toBe(404)
  expect(Object.keys(signInEndpoints).filter((path) => !reachable.includes(path)), 'the list names only real endpoints').toEqual([])
})
