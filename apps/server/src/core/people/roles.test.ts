import { expect, test } from 'vitest'
import { startFresh } from '../../test-support.ts'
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
