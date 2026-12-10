import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createFakeGoogle, jsonInit, madeUpPdf, startSignedIn, testRclone } from '../../test-support.ts'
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

/** A signed-in Almirah backing up to a local folder through rclone crypt, with one uploaded Document. */
async function backingUp() {
  await testRclone()
  const clock = { now: Date.parse('2026-12-06T10:00:00Z') }
  const s = await startSignedIn(() => clock.now)
  const remote = mkdtempSync(join(tmpdir(), 'almirah-remote-'))
  await s.app.request('/api/backups/password', s.signedIn(jsonInit('POST', { password: 'made-up backup words', saved: true })))
  await s.app.request('/api/backups/targets', s.signedIn(jsonInit('POST', { name: 'Made-up USB disk', config: 'type = local', folder: remote })))
  const pdf = await madeUpPdf('Made-up statement to keep safe')
  const form = new FormData()
  form.set('file', new File([new Uint8Array(pdf)], 'made-up-statement.pdf'))
  const { id }: { id: string } = await (await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))).json()
  const { hash } = await s.db.selectFrom('document').select('hash').where('id', '=', id).executeTakeFirstOrThrow()
  const file = join(s.dataDir, 'documents', hash.slice(0, 2), hash)
  /** The jobs that are due after `minutes`, and the backup work they start. */
  const after = async (minutes: number) => {
    clock.now += minutes * 60_000
    await s.jobs.tick()
    await s.backups.idle()
  }
  const targets = async () => ((await (await s.app.request('/api/backups/targets', s.signedIn())).json()) as { targets: { lastCopyAt: number | null; missing: number | null; checkedAt: number | null; failing: boolean; failingSince: number | null }[] }).targets
  return { ...s, clock, remote, pdf, id, file, after, targets }
}

test('a new Document is copied to the target within minutes (OPS-17)', async () => {
  const s = await backingUp()
  expect((await s.targets())[0]!.lastCopyAt).toBeNull()
  await s.after(5)
  expect((await s.targets())[0]!.lastCopyAt).toBe(s.clock.now)
}, 30_000)

test.each([
  ['deleted', (file: string) => rmSync(file)],
  ['damaged', (file: string) => writeFileSync(file, 'made-up damage')],
])('a Document whose file was %s is restored from a target when it is next opened (OPS-21, acceptance 6)', async (_what, harm) => {
  const s = await backingUp()
  await s.after(5)
  harm(s.file)
  const res = await s.app.request(`/api/documents/${s.id}/file`, s.signedIn())
  expect(res.status).toBe(200)
  expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(s.pdf))).toBe(true)
  expect(readFileSync(s.file).equals(Buffer.from(s.pdf))).toBe(true)
}, 30_000)

test('the weekly check repairs a damaged file from a target (OPS-22)', async () => {
  const s = await backingUp()
  await s.after(5)
  writeFileSync(s.file, 'made-up damage')
  await s.after(7 * 24 * 60)
  expect(readFileSync(s.file).equals(Buffer.from(s.pdf))).toBe(true)
  expect(await s.targets()).toEqual([expect.objectContaining({ checkedAt: s.clock.now, missing: 0 })])
}, 30_000)

test('the weekly check finds a Document a target lacks, says so, and has it sent again (OPS-22)', async () => {
  const s = await backingUp()
  await s.after(5)
  // The target loses what it held.
  for (const entry of readdirSync(s.remote)) rmSync(join(s.remote, entry), { recursive: true })
  await s.after(7 * 24 * 60)
  expect(await s.targets()).toEqual([expect.objectContaining({ checkedAt: s.clock.now, missing: 1 })])
  // Sent again by the next copy: so the file can be repaired from it once more.
  await s.after(5)
  rmSync(s.file)
  expect((await s.app.request(`/api/documents/${s.id}/file`, s.signedIn())).status).toBe(200)
}, 30_000)
