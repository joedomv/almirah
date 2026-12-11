import { expect, test } from 'vitest'
import { jsonInit, startSignedIn } from '../test-support.ts'
import { DEMO_LINE, DEMO_REFUSED, isDemo, markDemo } from './demo.ts'

// A demo Almirah (review finding 1): its lasting mark says so to every Member and on Status, and no real Source may be
// connected to it. Nothing in the app removes the mark.

test('a demo Almirah says so, before and after sign-in and on Status, and refuses Gmail and uploads', async () => {
  const s = await startSignedIn()
  expect(await isDemo(s.db)).toBe(false)
  expect(await (await s.app.request('/api/version')).json()).toMatchObject({ demo: false })
  await markDemo(s.db)

  expect(await (await s.app.request('/api/version')).json()).toMatchObject({ demo: true })
  expect(await (await s.app.request('/api/me', s.signedIn())).json()).toMatchObject({ demo: true })
  expect(await (await s.app.request('/api/status', s.signedIn())).json()).toMatchObject({ demo: DEMO_LINE })

  const gmail = await s.app.request('/api/sources/gmail/connect', s.signedIn(jsonInit('POST')))
  expect(gmail.status).toBe(409)
  expect(await gmail.json()).toEqual({ error: DEMO_REFUSED })
  const form = new FormData()
  form.set('file', new File(['made-up'], 'made-up.pdf', { type: 'application/pdf' }))
  const upload = await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))
  expect(upload.status).toBe(409)
  expect(await upload.json()).toEqual({ error: DEMO_REFUSED })
})

test('marking twice keeps one mark, and no route clears it', async () => {
  const s = await startSignedIn()
  await markDemo(s.db)
  await markDemo(s.db)
  expect(await s.db.selectFrom('meta').select('value').where('key', '=', 'demo').execute()).toHaveLength(1)
  for (const route of s.app.routes) expect(route.path).not.toMatch(/demo/)
})
