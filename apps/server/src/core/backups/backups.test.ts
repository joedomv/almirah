import { expect, test } from 'vitest'
import { createFakeGoogle, jsonInit, startSignedIn } from '../../test-support.ts'
import { ALMIRAH } from '../secrets/secrets.ts'

/** A set-up Almirah whose Google client is entered, where nobody has chosen backups yet, nor "later" (APP-26). */
async function unchosen() {
  const google = createFakeGoogle()
  const s = await startSignedIn(undefined, undefined, undefined, google.fetch)
  await s.secrets.set('google-client-id', ALMIRAH, google.clientId)
  await s.secrets.set('google-client-secret', ALMIRAH, google.clientSecret)
  // Test servers start with "later" chosen, so that other tests can connect Gmail; this one starts before the choice.
  await s.db.updateTable('almirah').set({ backups_later: 0 }).execute()
  const state = async () => ((await (await s.app.request('/api/backups/targets', s.signedIn())).json()) as { state: string }).state
  return { ...s, state }
}

test('connecting Gmail is refused until a backup target is chosen or "later" is picked, and "later" leaves a warning (APP-26, app shell acceptance 6 and 7)', async () => {
  const s = await unchosen()
  expect(await s.state()).toBe('none')
  const refused = await s.app.request('/api/sources/gmail/connect', s.signedIn(jsonInit('POST')))
  expect(refused.status).toBe(409)
  expect(await refused.json()).toEqual({ error: expect.stringContaining('Manage → Backups') })

  expect((await s.app.request('/api/backups/later', s.signedIn(jsonInit('POST')))).status).toBe(204)
  expect(await s.state()).toBe('later')
  expect((await s.app.request('/api/sources/gmail/connect', s.signedIn(jsonInit('POST')))).status).toBe(200)
})

test('only a Full Member chooses backups (HH-29, OPS-14)', async () => {
  const s = await unchosen()
  const asKavi = await s.join('Kavi Example', 'kavi@example.test', 'limited')
  expect((await s.app.request('/api/backups/later', asKavi(jsonInit('POST')))).status).toBe(403)
  expect((await s.app.request('/api/backups/targets', asKavi())).status).toBe(403)
  expect(await s.state()).toBe('none')
})
