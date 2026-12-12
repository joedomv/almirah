import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import pkg from '../../../package.json' with { type: 'json' }
import { createApp, migrations } from '../../app.ts'
import { madeUpPdf, jsonInit, startWithAlerts, testRclone } from '../../test-support.ts'
import { openDatabase } from '../db/open.ts'
import { loadMasterKey } from '../secrets/master-key.ts'
import { createSecrets } from '../secrets/secrets.ts'
import { createRclone, inSafe } from './rclone.ts'
import { restore as restoreDirectly } from './restore.ts'
import { holdDataLock } from '../db/lock.ts'

const PASSWORD = 'made-up backup words, kept in a password manager'
const CLI = join(import.meta.dirname, '../../cli.ts')

/** `almirah restore …`, as the operator runs it, typing the backup password. */
function restore(args: string[], { dataDir, keysDir, rclone, password = PASSWORD, home = mkdtempSync(join(tmpdir(), 'almirah-home-')) }: { dataDir: string; keysDir: string; rclone: string; password?: string; home?: string }) {
  const run = spawnSync(process.execPath, [CLI, 'restore', ...args], { input: `${password}\n`, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home, DATA_DIR: dataDir, KEYS_DIR: keysDir, RCLONE: rclone, TZ: 'Asia/Kolkata' }, timeout: 60_000 })
  return { status: run.status, out: run.stdout + run.stderr }
}

/** An Almirah with Members, Accounts, Captures, a connected Gmail and a Document, backed up to a local folder through rclone crypt. */
async function backedUp() {
  const rclone = await testRclone()
  const s = await startWithAlerts()
  await s.arrives()
  await s.app.request('/api/finance/accounts', s.signedIn(jsonInit('POST', { name: 'Made-up family savings', kind: 'savings', currency: 'INR', ownerId: null, balanceMinor: 123_400 })))
  const pdf = await madeUpPdf('Made-up statement to restore')
  const form = new FormData()
  form.set('file', new File([new Uint8Array(pdf)], 'made-up-statement.pdf'))
  const { id: documentId }: { id: string } = await (await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))).json()
  const remote = mkdtempSync(join(tmpdir(), 'almirah-remote-'))
  expect((await s.app.request('/api/backups/password', s.signedIn(jsonInit('POST', { password: PASSWORD, saved: true })))).status).toBe(204)
  expect((await s.app.request('/api/backups/targets', s.signedIn(jsonInit('POST', { name: 'Made-up USB disk', config: 'type = local', folder: remote })))).status).toBe(201)
  expect((await s.app.request('/api/backups/run', s.signedIn(jsonInit('POST')))).status).toBe(202)
  await s.backups.idle()
  const refreshToken = await s.secrets.get('gmail-refresh-token', s.ashaPerson)
  expect(refreshToken).toBeTruthy()
  return { s, rclone, remote, pdf, documentId, refreshToken }
}

/** The rclone config the operator gives restore: the target as a remote of their own, named `usb`. */
function operatorConfig() {
  const file = join(mkdtempSync(join(tmpdir(), 'almirah-rclone-')), 'rclone.conf')
  writeFileSync(file, '[usb]\ntype = local\n')
  return file
}

test('a restore onto an empty host, from the latest snapshot, signs a Member in to their data with Gmail still connected (OPS-18, OPS-24, OPS-26, acceptance 7)', async () => {
  const { s, rclone, remote, pdf, documentId, refreshToken } = await backedUp()
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(s.clock.now)
  const accountsBefore = await s.get<unknown>('/api/finance/accounts')
  // OPS-15: nothing on the target can be read without the backup password.
  const sent = readdirSync(remote, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  expect(sent.length).toBeGreaterThan(2)
  for (const entry of sent) {
    const bytes = readFileSync(join(entry.parentPath, entry.name))
    expect(bytes.includes('SQLite format')).toBe(false)
    expect(bytes.includes('Made-up')).toBe(false)
  }

  // The host is lost: its data and its key are gone.
  await s.db.destroy()
  rmSync(s.dataDir, { recursive: true, force: true })
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-restored-'))
  const keysDir = join(mkdtempSync(join(tmpdir(), 'almirah-keys-')), 'keys')
  const restored = restore(['--from', `usb:${remote}`, '--config', operatorConfig(), '--date', today], { dataDir, keysDir, rclone })
  expect(restored.out).not.toContain(PASSWORD)
  expect(restored.status, restored.out).toBe(0)

  // A server started as main.ts starts it, on what restore rebuilt.
  const masterKey = loadMasterKey({ keysDir, dataDir })
  expect(masterKey.equals(s.masterKey)).toBe(true)
  const db = await openDatabase({ dataDir, version: pkg.version, migrations })
  const secrets = createSecrets({ db, masterKey })
  const app = await createApp({ db, secrets, documentsDir: join(dataDir, 'documents'), now: () => s.clock.now, log: () => {} })
  const origin = 'http://almirah.example.test'
  const signIn = await app.request(`${origin}/api/auth/sign-in/email`, { ...jsonInit('POST', { email: 'asha@example.test', password: 'made-up horse battery' }), headers: { 'content-type': 'application/json', origin } })
  expect(signIn.status).toBe(200)
  const asAsha = { headers: { cookie: signIn.headers.get('set-cookie')!.split(';')[0]! } }

  expect(await (await app.request('/api/finance/accounts', asAsha)).json()).toEqual(accountsBefore)
  const file = await app.request(`/api/documents/${documentId}/file`, asAsha)
  expect(file.status).toBe(200)
  expect(Buffer.from(await file.arrayBuffer()).equals(Buffer.from(pdf))).toBe(true)
  const gmail: { connections: { address: string; status: string }[] } = await (await app.request('/api/sources/gmail', asAsha)).json()
  expect(gmail.connections).toEqual([expect.objectContaining({ address: 'asha@example.test', status: 'connected' })])
  // The Gmail token is still readable under the restored key (OPS-26).
  expect(await secrets.get('gmail-refresh-token', s.ashaPerson)).toBe(refreshToken)
  await db.destroy()
}, 60_000)

/** Every file under a folder, with its bytes: what a restore must leave alone. */
const contents = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => [join(entry.parentPath, entry.name).slice(dir.length), readFileSync(join(entry.parentPath, entry.name)).toString('base64')]),
  )

test('restore refuses to replace a database without --force, and a restore that fails leaves the data folder as it was (OPS-25)', async () => {
  const { s, rclone, remote } = await backedUp()
  await s.db.destroy()
  const keysDir = join(mkdtempSync(join(tmpdir(), 'almirah-keys-')), 'keys')
  const from = ['--from', `usb:${remote}`, '--config', operatorConfig()]
  const before = contents(s.dataDir)

  const refused = restore(from, { dataDir: s.dataDir, keysDir, rclone })
  expect(refused.status).toBe(1)
  expect(refused.out).toContain('--force')

  // A wrong password finds no snapshot; a day with none finds none either. Nothing is changed, nothing left behind.
  for (const [args, password] of [[[...from, '--force'], 'made-up wrong words'], [[...from, '--force', '--date', '2020-01-01'], PASSWORD]] as const) {
    const failed = restore([...args], { dataDir: s.dataDir, keysDir, rclone, password })
    expect(failed.status, failed.out).toBe(1)
    expect(failed.out).toContain('Nothing was changed')
    expect(contents(s.dataDir)).toEqual(before)
    expect(existsSync(keysDir)).toBe(false)
  }

  // With --force it replaces them, and keeps what was there aside.
  writeFileSync(join(s.dataDir, 'almirah.db'), 'made-up newer database')
  const forced = restore([...from, '--force'], { dataDir: s.dataDir, keysDir, rclone })
  expect(forced.status, forced.out).toBe(0)
  const aside = readdirSync(s.dataDir).find((entry) => entry.startsWith('.before-restore-'))!
  expect(readFileSync(join(s.dataDir, aside, 'almirah.db'), 'utf8')).toBe('made-up newer database')
  expect(readFileSync(join(s.dataDir, 'almirah.db')).subarray(0, 15).toString()).toBe('SQLite format 3')
  expect(readdirSync(s.dataDir).filter((entry) => entry.startsWith('.restore-'))).toEqual([])
}, 60_000)

test('without --config, restore finds the remote in the operator\'s own rclone config, as rclone itself would (review finding 12, OPS-24)', async () => {
  const { s, rclone, remote } = await backedUp()
  await s.db.destroy()
  const home = mkdtempSync(join(tmpdir(), 'almirah-home-'))
  mkdirSync(join(home, '.config', 'rclone'), { recursive: true })
  writeFileSync(join(home, '.config', 'rclone', 'rclone.conf'), '[usb]\ntype = local\n')
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-restored-'))
  const restored = restore(['--from', `usb:${remote}`], { dataDir, keysDir: join(dataDir, '..', 'keys-' + Date.now()), rclone, home })
  expect(restored.status, restored.out).toBe(0)
  expect(existsSync(join(dataDir, 'almirah.db'))).toBe(true)
}, 60_000)

test('an unfinished Snapshot, newer than the last good one, does not hide it from restore (review finding 5, OPS-24)', async () => {
  const { s, rclone, remote } = await backedUp()
  // A run cut off after its key: no database, no completion marker.
  const safe = createRclone({ bin: rclone, timeoutMs: 20_000 })
  const env = await safe.operator(`usb:${remote}`, PASSWORD, operatorConfig())
  await safe.run(['rcat', inSafe('snapshots/2099-01-01T000000-made0up/master.key')], env, 'made-up key')
  await s.db.destroy()

  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-restored-'))
  const restored = restore(['--from', `usb:${remote}`, '--config', operatorConfig()], { dataDir, keysDir: join(dataDir, '..', `keys-${Date.now()}`), rclone })
  expect(restored.status, restored.out).toBe(0)
  expect(restored.out).not.toContain('2099')
}, 60_000)

test('a Snapshot run removes an unfinished one it finds (review finding 5, OPS-19)', async () => {
  const { s, rclone, remote } = await backedUp()
  const safe = createRclone({ bin: rclone, timeoutMs: 20_000 })
  const env = await safe.operator(`usb:${remote}`, PASSWORD, operatorConfig())
  await safe.run(['rcat', inSafe('snapshots/2099-01-01T000000-made0up/master.key')], env, 'made-up key')
  await s.app.request('/api/backups/run', s.signedIn(jsonInit('POST')))
  await s.backups.idle()
  const names: { Name: string }[] = JSON.parse((await safe.run(['lsjson', '--dirs-only', inSafe('snapshots')], env)).toString())
  expect(names.map((entry) => entry.Name).filter((name) => name.startsWith('2099'))).toEqual([])
}, 60_000)

test('a Snapshot sends the Documents its own copy of the database names, even one deleted from the live database meanwhile (review finding 6, OPS-18)', async () => {
  await testRclone()
  const s = await startWithAlerts()
  const pdf = await madeUpPdf('Made-up statement deleted at the wrong moment')
  const form = new FormData()
  form.set('file', new File([new Uint8Array(pdf)], 'made-up-statement.pdf'))
  const { id }: { id: string } = await (await s.app.request('/api/documents', s.signedIn({ method: 'POST', body: form }))).json()
  const remote = mkdtempSync(join(tmpdir(), 'almirah-remote-'))
  await s.app.request('/api/backups/password', s.signedIn(jsonInit('POST', { password: PASSWORD, saved: true })))
  await s.app.request('/api/backups/targets', s.signedIn(jsonInit('POST', { name: 'Made-up USB disk', config: 'type = local', folder: remote })))
  const queued = await s.backups.snapshot()
  // Deleted after the database was copied, before anything was sent.
  await s.db.updateTable('capture').set({ document_id: null }).where('document_id', '=', id).execute()
  await s.db.deleteFrom('document').where('id', '=', id).execute()
  await Promise.all(queued)
  const safe = createRclone({ bin: await testRclone(), timeoutMs: 20_000 })
  const env = await safe.operator(`usb:${remote}`, PASSWORD, operatorConfig())
  const sent: unknown[] = JSON.parse((await safe.run(['lsjson', '-R', '--files-only', inSafe('documents')], env)).toString())
  expect(sent).toHaveLength(1)
}, 60_000)

/** The same operator's target, through rclone crypt, to change what is on it. */
async function onTarget(rclone: string, remote: string) {
  const safe = createRclone({ bin: rclone, timeoutMs: 20_000 })
  const env = await safe.operator(`usb:${remote}`, PASSWORD, operatorConfig())
  return (args: string[]) => safe.run(args, env)
}

/** A host with data and a key of its own, which a forced restore replaces. */
function livedIn() {
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-live-'))
  const keysDir = join(mkdtempSync(join(tmpdir(), 'almirah-keys-')), 'keys')
  mkdirSync(keysDir)
  writeFileSync(join(dataDir, 'almirah.db'), 'made-up live database')
  writeFileSync(join(keysDir, 'master.key'), Buffer.alloc(32, 7), { mode: 0o400 })
  return { dataDir, keysDir }
}

test('a forced restore keeps the old key aside with the old data, unreadable to others (review finding 2, OPS-25)', async () => {
  const { s, rclone, remote } = await backedUp()
  await s.db.destroy()
  const { dataDir, keysDir } = livedIn()
  const forced = restore(['--from', `usb:${remote}`, '--config', operatorConfig(), '--force'], { dataDir, keysDir, rclone })
  expect(forced.status, forced.out).toBe(0)
  const aside = readdirSync(keysDir).find((entry) => entry.startsWith('master.key.before-restore-'))!
  expect(readFileSync(join(keysDir, aside)).equals(Buffer.alloc(32, 7))).toBe(true)
  expect(statSync(join(keysDir, aside)).mode & 0o777).toBe(0o400)
  expect(readFileSync(join(keysDir, 'master.key')).equals(s.masterKey)).toBe(true)
}, 60_000)

test('a restore whose Documents fail to download or verify changes nothing (review finding 4, OPS-25)', async () => {
  const { s, rclone, remote } = await backedUp()
  await s.db.destroy()
  await (await onTarget(rclone, remote))(['purge', inSafe('documents')])
  const { dataDir, keysDir } = livedIn()
  const before = { data: contents(dataDir), keys: contents(keysDir) }
  const failed = restore(['--from', `usb:${remote}`, '--config', operatorConfig(), '--force'], { dataDir, keysDir, rclone })
  expect(failed.status, failed.out).toBe(1)
  expect(failed.out).toContain('Nothing was changed')
  expect({ data: contents(dataDir), keys: contents(keysDir) }).toEqual(before)
}, 60_000)

test('restore refuses while the server holds the data folder (review finding 3, OPS-25)', async () => {
  const { s, rclone, remote } = await backedUp()
  await s.db.destroy()
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-restored-'))
  const lock = holdDataLock(dataDir, 'server')
  const refused = restore(['--from', `usb:${remote}`, '--config', operatorConfig()], { dataDir, keysDir: join(dataDir, '..', `keys-${Date.now()}`), rclone })
  lock.release()
  expect(refused.status).toBe(1)
  expect(refused.out).toContain('The Almirah is running on this data folder')
  expect(readdirSync(dataDir)).toEqual([])
}, 60_000)

test('a database that appears while restore downloads is not overwritten without --force (review finding 3, OPS-25)', async () => {
  const { s, rclone, remote } = await backedUp()
  await s.db.destroy()
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-restored-'))
  // An rclone that, as it downloads, sees a server start on the same folder and write its database.
  const racing = join(mkdtempSync(join(tmpdir(), 'almirah-rclone-')), 'rclone')
  writeFileSync(racing, `#!/bin/sh\nif [ "$2" = copy ]; then echo made-up > "${dataDir}/almirah.db"; fi\nexec "${rclone}" "$@"\n`, { mode: 0o755 })
  const refused = restore(['--from', `usb:${remote}`, '--config', operatorConfig()], { dataDir, keysDir: join(dataDir, '..', `keys-${Date.now()}`), rclone: racing })
  expect(refused.status, refused.out).toBe(1)
  expect(refused.out).toContain('Nothing was changed')
  expect(readFileSync(join(dataDir, 'almirah.db'), 'utf8')).toBe('made-up\n')
}, 60_000)

test('a rename that fails after the first move is undone, data and key alike; if undoing fails too, restore says where things are (review finding 3, OPS-25)', async () => {
  const { s, rclone, remote } = await backedUp()
  await s.db.destroy()
  const { dataDir, keysDir } = livedIn()
  const before = { data: contents(dataDir), keys: contents(keysDir) }
  const options = { dataDir, keysDir, from: `usb:${remote}`, rcloneConfig: operatorConfig(), force: true, password: PASSWORD, rclone, log: () => {} }
  // The third rename fails: the old data and the old key are already aside.
  let renames = 0
  const failsThird = (from: string, to: string) => {
    if (++renames === 3) throw new Error('made-up disk failure')
    renameSync(from, to)
  }
  await expect(restoreDirectly({ ...options, rename: failsThird })).rejects.toThrow(/^Nothing was changed/)
  expect({ data: contents(dataDir), keys: contents(keysDir) }).toEqual(before)

  // Now the undoing fails as well: the message names what was left where.
  renames = 0
  const failsFromThird = (from: string, to: string) => {
    if (++renames >= 3) throw new Error('made-up disk failure')
    renameSync(from, to)
  }
  const error = await restoreDirectly({ ...options, rename: failsFromThird }).catch((e: unknown) => (e instanceof Error ? e.message : ''))
  expect(error).not.toContain('Nothing was changed')
  expect(error).toMatch(/could not be put back/)
  expect(error).toContain(join(keysDir, 'master.key'))
}, 60_000)
