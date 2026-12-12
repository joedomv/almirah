import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createFakeGoogle, jsonInit, madeUpPdf, startSignedIn, startWithAlerts, testRclone } from '../../test-support.ts'
import { ALMIRAH } from '../secrets/secrets.ts'
import { createBackups, snapshotsToKeep } from './backups.ts'

/** A set-up Almirah whose Google client is entered, where nobody has chosen backups yet, nor "later" (APP-26). */
async function unchosen() {
  const google = createFakeGoogle()
  const s = await startSignedIn(undefined, undefined, undefined, google.fetch)
  await s.secrets.set('google-client-id', ALMIRAH, google.clientId)
  await s.secrets.set('google-client-secret', ALMIRAH, google.clientSecret)
  // Test servers start with "later" chosen, so that other tests can connect Gmail; this one starts before the choice.
  await s.db.updateTable('almirah').set({ backups_later: 0 }).execute()
  const state = async () => {
    const body: { state: string } = await (await s.app.request('/api/backups/targets', s.signedIn())).json()
    return body.state
  }
  return { ...s, google, state }
}

test('connecting Gmail is refused until a backup target is chosen or "later" is picked, and "later" leaves a warning (APP-26, app shell acceptance 6 and 7)', async () => {
  const s = await unchosen()
  expect(await s.state()).toBe('none')
  const refused = await s.app.request('/api/sources/gmail/connect', s.signedIn(jsonInit('POST')))
  expect(refused.status).toBe(409)
  expect(await refused.json()).toEqual({ error: expect.stringContaining('Manage → Backups'), needs: 'backups' })

  expect((await s.app.request('/api/backups/later', s.signedIn(jsonInit('POST')))).status).toBe(204)
  expect(await s.state()).toBe('later')
  expect((await s.app.request('/api/sources/gmail/connect', s.signedIn(jsonInit('POST')))).status).toBe(200)
})

test('confirming a Gmail account is refused too once backups stop being set up, and nothing is connected (review finding 14, APP-26)', async () => {
  const s = await unchosen()
  const remote = mkdtempSync(join(tmpdir(), 'almirah-remote-'))
  await s.app.request('/api/backups/password', s.signedIn(jsonInit('POST', { password: 'made-up backup words', saved: true })))
  const { id }: { id: string } = await (await s.app.request('/api/backups/targets', s.signedIn(jsonInit('POST', { name: 'Made-up USB disk', config: 'type = local', folder: remote })))).json()
  expect(await s.state()).toBe('ready')
  const started: { url: string } = await (await s.app.request('/api/sources/gmail/connect', s.signedIn(jsonInit('POST')))).json()
  const state = new URL(started.url).searchParams.get('state') ?? ''
  await s.app.request(`/api/sources/gmail/callback?${new URLSearchParams({ state, code: s.google.consent('asha@example.test', started.url) })}`)
  // The last target goes before the Member confirms, as it could before "later" was asked for with it (final review, privacy 9).
  await s.db.deleteFrom('backup_target').where('id', '=', id).execute()
  expect(await s.state()).toBe('none')
  const confirm = await s.app.request('/api/sources/gmail/confirm', s.signedIn(jsonInit('POST')))
  expect(confirm.status).toBe(409)
  expect(await s.db.selectFrom('gmail_connection').selectAll().execute()).toEqual([])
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
  const targets = async () => {
    const body: { targets: { lastCopyAt: number | null; missing: number | null; checkedAt: number | null; failing: boolean; failingSince: number | null }[] } = await (await s.app.request('/api/backups/targets', s.signedIn())).json()
    return body.targets
  }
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

test('snapshots are kept for 7 days, 4 weeks and 12 months: the newest of each (OPS-19)', () => {
  // Every day from 2025-11-01 to 2026-12-06, twice a day, as "back up now" may add to the nightly one.
  const names: string[] = []
  for (let day = Date.parse('2025-11-01'); day <= Date.parse('2026-12-06'); day += 24 * 60 * 60_000) {
    const date = new Date(day).toISOString().slice(0, 10)
    names.push(`${date}T0300`, `${date}T2300`)
  }
  expect([...snapshotsToKeep(names)].sort()).toEqual([
    // The newest of each month back to January 2026: twelve months, December 2026 among them.
    '2026-01-31T2300', '2026-02-28T2300', '2026-03-31T2300', '2026-04-30T2300', '2026-05-31T2300', '2026-06-30T2300',
    '2026-07-31T2300', '2026-08-31T2300', '2026-09-30T2300', '2026-10-31T2300',
    // The newest of each of the last four weeks, which start on Mondays 2026-11-16, 11-23, 11-30: Sundays' last.
    '2026-11-15T2300', '2026-11-22T2300', '2026-11-29T2300',
    // November's newest, and the last seven days.
    '2026-11-30T2300', '2026-12-01T2300', '2026-12-02T2300', '2026-12-03T2300', '2026-12-04T2300', '2026-12-05T2300', '2026-12-06T2300',
  ])
})

/**
 * The real rclone, except for a target whose configuration asks it to misbehave: `hang = yes` hangs every run,
 * `fail_rcat = yes` fails every upload of a key (so every Snapshot), `fail_lsjson = yes` fails every listing.
 */
async function hangingRclone() {
  const real = await testRclone()
  const file = join(mkdtempSync(join(tmpdir(), 'almirah-rclone-')), 'rclone')
  const fails = (verb: string, key: string) => `  if [ "$a" = ${verb} ] && [ -n "$RCLONE_CONFIG_ALMIRAHTARGET_${key}" ]; then exit 1; fi`
  writeFileSync(file, ['#!/bin/sh', 'if [ -n "$RCLONE_CONFIG_ALMIRAHTARGET_HANG" ]; then exec sleep 600; fi', 'for a in "$@"; do', fails('rcat', 'FAIL_RCAT'), fails('lsjson', 'FAIL_LSJSON'), 'done', `exec "${real}" "$@"`, ''].join('\n'), { mode: 0o755 })
  return file
}

/** A misbehaving target added to `s`, and backups that use `hangingRclone`. */
async function misbehaving(s: Awaited<ReturnType<typeof backingUp>>, config: string, { first = false } = {}) {
  await s.app.request('/api/backups/targets', s.signedIn(jsonInit('POST', { name: 'Made-up bad drive', config: `type = local\n${config}`, folder: mkdtempSync(join(tmpdir(), 'almirah-remote-')) })))
  // Tried before the good target when `first`.
  if (first) await s.db.updateTable('backup_target').set({ added_at: 0 }).where('name', '=', 'Made-up bad drive').execute()
  return createBackups({ db: s.db, secrets: s.secrets, dataDir: s.dataDir, keysDir: s.keysDir, masterKey: s.masterKey, rclone: await hangingRclone(), timeoutMs: 1_500, now: () => s.clock.now, log: () => {} })
}

test('a target whose Snapshots keep failing stays failing, though Document copies with nothing to send come and go (review finding 9, OPS-23)', async () => {
  const s = await backingUp()
  const backups = await misbehaving(s, 'fail_rcat = yes')
  await Promise.all(await backups.copyDocuments())
  await Promise.all(await backups.snapshot())
  s.clock.now += 25 * 60 * 60_000
  await Promise.all(await backups.snapshot())
  // Nothing new to send: the copy reaches no target, so it says nothing of the Snapshots' failure.
  await Promise.all(await backups.copyDocuments())
  const bad = (await s.targets())[1]!
  expect(bad).toMatchObject({ failing: true })
}, 30_000)

test('a weekly check whose listing fails is a failure, not an empty target (review finding 9, OPS-22)', async () => {
  const s = await backingUp()
  const backups = await misbehaving(s, 'fail_lsjson = yes')
  await Promise.all(await backups.copyDocuments())
  await Promise.all(await backups.check())
  expect((await s.targets())[1]).toMatchObject({ checkedAt: null, failingSince: s.clock.now })
}, 30_000)

test('the weekly check repairs a damaged file without holding the job runner, and a hung target does not hold up the others (review finding 10, OPS-22)', async () => {
  const s = await backingUp()
  await s.after(5)
  const backups = await misbehaving(s, 'hang = yes', { first: true })
  writeFileSync(s.file, 'made-up damage')
  const started = Date.now()
  const queued = await backups.check()
  expect(Date.now() - started).toBeLessThan(1_000)
  // The good target, second in line, checks and repairs while the first still hangs.
  await queued[1]
  expect(Date.now() - started).toBeLessThan(1_400)
  expect(readFileSync(s.file).equals(Buffer.from(s.pdf))).toBe(true)
  await Promise.all(queued)
}, 30_000)

test('a target that hangs delays neither the job runner nor another target, is stopped after its time, and after a day of failing every Full Member is told (OPS-23)', async () => {
  const s = await backingUp()
  const asRavi = await s.join()
  const backups = await misbehaving(s, 'hang = yes')
  const states = async () => {
    const body: { targets: { name: string; lastSnapshotAt: number | null; failing: boolean }[] } = await (await s.app.request('/api/backups/targets', asRavi())).json()
    return body.targets
  }

  const started = Date.now()
  const [disk, hanging] = await backups.snapshot()
  expect(Date.now() - started).toBeLessThan(1_000)
  await disk
  expect(await states()).toEqual([expect.objectContaining({ name: 'Made-up USB disk', lastSnapshotAt: s.clock.now }), expect.objectContaining({ name: 'Made-up bad drive', lastSnapshotAt: null })])
  await hanging
  expect(Date.now() - started).toBeLessThan(10_000)

  // Failing, but not yet for a day; then for a day.
  expect((await states()).map((target) => target.failing)).toEqual([false, false])
  s.clock.now += 24 * 60 * 60_000
  await Promise.all(await backups.snapshot())
  expect((await states()).map((target) => target.failing)).toEqual([false, true])
}, 30_000)

test('two Full Members setting the backup password at once: one sets it, the other is told it is set already (OPS-16)', async () => {
  const s = await startSignedIn()
  const asRavi = await s.join()
  const send = (as: typeof s.signedIn, password: string) => s.app.request('/api/backups/password', as(jsonInit('POST', { password, saved: true })))
  const answers = await Promise.all([send(s.signedIn, 'made-up words of Asha'), send(asRavi, 'made-up words of Ravi')])
  expect(answers.map((res) => res.status).sort()).toEqual([204, 409])
  const kept = await s.secrets.get('backup-password', ALMIRAH)
  expect(kept).toBe(answers[0]!.status === 204 ? 'made-up words of Asha' : 'made-up words of Ravi')
})

test('a target configuration that tries to run a command is refused, and one stored before this check is never used (review finding 1, OPS-14)', async () => {
  const s = await backingUp()
  const marker = join(mkdtempSync(join(tmpdir(), 'almirah-pwned-')), 'ran')
  const hostile = `type = webdav\nurl = https://made-up.example.test\nbearer_token_command = touch ${marker}`
  const refused = await s.app.request('/api/backups/targets', s.signedIn(jsonInit('POST', { name: 'Made-up hostile', folder: 'almirah', config: hostile })))
  expect(refused.status).toBe(400)
  expect(await refused.json()).toEqual({ error: expect.stringContaining('cannot be used') })

  // Kept before this check existed: the backup refuses to hand it to rclone.
  const [target] = await s.db.selectFrom('backup_target').select('id').execute()
  await s.secrets.set(`backup-target:${target!.id}`, ALMIRAH, hostile)
  await s.after(60)
  await s.backups.idle()
  expect(existsSync(marker)).toBe(false)
  expect(await s.targets()).toEqual([expect.objectContaining({ failingSince: expect.any(Number) })])
}, 30_000)

test('a Snapshot is recorded once its marker is written, though removing old ones fails, and that failure is kept apart (review of #54 finding 5, OPS-19, OPS-23)', async () => {
  const s = await backingUp()
  // Listing the target fails: the Snapshot itself is sent, only the pruning after it cannot run.
  const backups = await misbehaving(s, 'fail_lsjson = yes')
  await Promise.all(await backups.snapshot())
  await backups.idle()
  const bad = await s.db.selectFrom('backup_target').selectAll().where('name', '=', 'Made-up bad drive').executeTakeFirstOrThrow()
  expect(bad).toMatchObject({ last_snapshot_at: s.clock.now, snapshot_failing_since: null, prune_failing_since: s.clock.now })
  expect(backups.failing(bad)).toEqual({ failingSince: s.clock.now, failing: false })
}, 30_000)

test('a Document a Snapshot sends first counts as the last Document copied (review of #54 finding 6, OPS-35)', async () => {
  const s = await backingUp()
  await Promise.all(await s.backups.snapshot())
  await s.backups.idle()
  expect((await s.targets())[0]!.lastCopyAt).toBe(s.clock.now)
}, 30_000)

test('the last backup target is removed only with "later" chosen in the same step; one of several is removed as it is (final review, privacy 9)', async () => {
  const s = await unchosen()
  const remote = mkdtempSync(join(tmpdir(), 'almirah-remote-'))
  await s.app.request('/api/backups/password', s.signedIn(jsonInit('POST', { password: 'made-up backup words', saved: true })))
  const add = async (name: string) => {
    const added: { id: string } = await (await s.app.request('/api/backups/targets', s.signedIn(jsonInit('POST', { name, config: 'type = local', folder: remote })))).json()
    return added.id
  }
  const [usb, other] = [await add('Made-up USB disk'), await add('Made-up other disk')]
  expect((await s.app.request(`/api/backups/targets/${other}`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  const refused = await s.app.request(`/api/backups/targets/${usb}`, s.signedIn({ method: 'DELETE' }))
  expect(refused.status).toBe(409)
  expect(await refused.json()).toEqual({ error: expect.stringContaining('later') })
  expect(await s.state()).toBe('ready')
  expect((await s.app.request(`/api/backups/targets/${usb}?later=true`, s.signedIn({ method: 'DELETE' }))).status).toBe(204)
  expect(await s.state()).toBe('later')
})

test('with no backup target and no "later", connected Sources import nothing, and Sources says why (final review, privacy 9)', async () => {
  const s = await startWithAlerts()
  await s.db.updateTable('almirah').set({ backups_later: 0 }).execute()
  await s.arrives()
  expect(await s.db.selectFrom('capture').select('id').execute()).toEqual([])
  expect(s.google.fetched()).toEqual([])
  const gmail: { stopped: string | null } = await (await s.app.request('/api/sources/gmail', s.signedIn())).json()
  expect(gmail.stopped).toContain('Manage → Backups')
  // Backups chosen again, the next fetch imports what waited.
  await s.app.request('/api/backups/later', s.signedIn(jsonInit('POST')))
  await s.arrives(undefined)
  expect(await s.db.selectFrom('capture').select('id').execute()).not.toEqual([])
})
