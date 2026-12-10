import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import SQLite from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { newId } from '../db/id.ts'
import { holdDataLock } from '../db/lock.ts'
import type { Database } from '../db/open.ts'
import { SafeError, safeMessage } from '../safe-error.ts'
import { ALMIRAH, createSecrets } from '../secrets/secrets.ts'
import { documentPath, documentsIn, snapshotsOn } from './backups.ts'
import { createRclone, inSafe } from './rclone.ts'

export interface RestoreOptions {
  dataDir: string
  keysDir: string
  /** The target, as a remote in the operator's rclone config: `remote:folder` (OPS-24). */
  from: string
  /** The operator's rclone config file holding that remote. Left out, rclone's own default. */
  rcloneConfig?: string
  /** `YYYY-MM-DD` in the Almirah's time zone: that day's newest Snapshot. Left out, the newest of all. */
  date?: string
  /** OPS-25: only with this are an existing database and key replaced. They are kept aside, not deleted. */
  force?: boolean
  password: string
  rclone: string
  timeoutMs?: number
  log: (line: string) => void
  /** How files are moved into place. Tests pass one that fails. */
  rename?: (from: string, to: string) => void
}

/**
 * `almirah restore` (OPS-24 to OPS-26): rebuilds `data/` and `keys/` from a Snapshot on a target. It holds the data
 * folder's lock, which the server also takes, so neither runs on the folder while the other does. Everything is
 * downloaded and checked beside the data first: the database, that the key opens its secrets, and every Document file
 * the database names. Only then are files moved into place, by renames, after checking again that nothing appeared
 * meanwhile; a rename that fails undoes those before it. Every error says whether anything was changed.
 */
export async function restore({ dataDir, keysDir, from, rcloneConfig, date, force = false, password, rclone: bin, timeoutMs = 60 * 60_000, log, rename = renameSync }: RestoreOptions) {
  const keyFile = join(keysDir, 'master.key')
  const live = () => existsSync(join(dataDir, 'almirah.db')) || existsSync(keyFile)
  const refuse = () => new SafeError(`${dataDir} already holds a database, or ${keysDir} a key. Restoring replaces them: run it again with --force to do that.`)
  mkdirSync(dataDir, { recursive: true })
  const lock = unchanged(() => holdDataLock(dataDir, 'restore'))
  const staged = join(dataDir, `.restore-${newId()}`)
  try {
    const { key, documents } = await unchangedAsync(async () => {
      if (!force && live()) throw refuse()
      const rclone = createRclone({ bin, timeoutMs })
      const env = await rclone.operator(from, password, rcloneConfig)
      // Only finished Snapshots. A wrong password lists none.
      const { complete } = await snapshotsOn(rclone.run, env).catch(() => ({ complete: [] as string[] }))
      const name = complete.filter((snapshot) => !date || snapshot.startsWith(`${date}T`)).sort().at(-1)
      if (!name) throw new SafeError(`No Snapshot ${date ? `of ${date} ` : ''}was found on ${from}. Check the target, the date and the backup password.`)
      log(`Restoring the Snapshot taken at ${name}.`)
      await rclone.run(['copy', inSafe(`snapshots/${name}`), join(staged, 'snapshot')], env)
      const key = readFileSync(join(staged, 'snapshot', 'master.key'))
      await checked(join(staged, 'snapshot', 'almirah.db'), key)
      // Every Document file the database names, each verified: one that fails to download or to match is a failure.
      const hashes = documentsIn(join(staged, 'snapshot', 'almirah.db'))
      const documents = join(staged, 'documents')
      if (hashes.length) await rclone.run(['copy', '--files-from-raw', '-', inSafe('documents'), documents], env, hashes.map(documentPath).join('\n'))
      const missing = hashes.filter((hash) => !whole(join(documents, documentPath(hash)), hash))
      if (missing.length) throw new SafeError(`${missing.length} of the ${hashes.length} Documents this Snapshot names are missing or damaged on the target.`)
      // Checked again just before anything moves: the lock is still ours, and no database or key has appeared.
      if (!lock.held()) throw new SafeError('Another process took over the data folder during the restore.')
      if (!force && live()) throw refuse()
      return { key, documents: hashes.length ? documents : undefined }
    })
    moveIntoPlace({ staged, documents, dataDir, keyFile, key, force, log, rename })
  } finally {
    rmSync(staged, { recursive: true, force: true })
    lock.release()
  }
  log('Restored. Start the Almirah: Members sign in with their passwords as before.')
}

/** Errors before anything is moved say so. */
function unchanged<T>(work: () => T): T {
  try {
    return work()
  } catch (e) {
    throw new SafeError(`Nothing was changed. ${safeMessage(e)}`)
  }
}
async function unchangedAsync<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (e) {
    throw new SafeError(`Nothing was changed. ${safeMessage(e)}`)
  }
}

const whole = (file: string, hash: string) => existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === hash

/** Checks the Snapshot's database is whole, and that its key opens its secrets (OPS-26). */
async function checked(databaseFile: string, key: Buffer) {
  if (key.length !== 32) throw new SafeError('The Snapshot\'s master key is damaged.')
  const sqlite = new SQLite(databaseFile, { readonly: true })
  const integrity = sqlite.pragma('integrity_check', { simple: true })
  sqlite.close()
  if (integrity !== 'ok') throw new SafeError('The Snapshot\'s database is damaged.')
  const db = new Kysely<Database>({ dialect: new SqliteDialect({ database: new SQLite(databaseFile, { readonly: true }) }) })
  try {
    // The cookie-signing secret exists from the first start: if it decrypts, so will the rest.
    await createSecrets({ db, masterKey: key }).get('auth-secret', ALMIRAH).catch(() => {
      throw new SafeError('The Snapshot\'s master key does not open its secrets.')
    })
  } finally {
    await db.destroy()
  }
}

/**
 * The last step: renames on one disk each. With `force`, what the data folder held is first moved into
 * `.before-restore-<id>`, and the old key to `master.key.before-restore-<id>` beside it, which keeps its mode. Any
 * rename that fails undoes those before it; if undoing fails too, the error says where each file was left.
 */
function moveIntoPlace({ staged, documents, dataDir, keyFile, key, force, log, rename }: { staged: string; documents?: string; dataDir: string; keyFile: string; key: Buffer; force: boolean; log: (line: string) => void; rename: (from: string, to: string) => void }) {
  const done: [string, string][] = []
  const move = (from: string, to: string) => {
    rename(from, to)
    done.push([from, to])
  }
  const id = newId()
  const keyAside = `${keyFile}.${id}.part`
  unchanged(() => {
    mkdirSync(join(keyFile, '..'), { recursive: true })
    writeFileSync(keyAside, key, { mode: 0o400, flag: 'wx' })
  })
  try {
    if (force) {
      const before = join(dataDir, `.before-restore-${id}`)
      const old = readdirSync(dataDir).filter((entry) => entry !== 'almirah.lock' && !entry.startsWith('.restore-') && !entry.startsWith('.before-restore-'))
      if (old.length) mkdirSync(before)
      for (const entry of old) move(join(dataDir, entry), join(before, entry))
      if (existsSync(keyFile)) move(keyFile, `${keyFile}.before-restore-${id}`)
      if (old.length) log(`What ${dataDir} held before is kept in ${before}, and the old key beside the new one. Delete them once the Almirah works.`)
    }
    move(join(staged, 'snapshot', 'almirah.db'), join(dataDir, 'almirah.db'))
    if (documents) move(documents, join(dataDir, 'documents'))
    move(keyAside, keyFile)
  } catch (e) {
    const stuck: string[] = []
    for (const [from, to] of done.reverse()) {
      try {
        rename(to, from)
      } catch {
        stuck.push(`${from} is at ${to}`)
      }
    }
    rmSync(keyAside, { force: true })
    if (stuck.length) throw new SafeError(`Restoring failed while moving files into place (${safeMessage(e)}), and these could not be put back: ${stuck.join('; ')}. Move them back by hand before starting the Almirah.`)
    throw new SafeError(`Nothing was changed. Restoring failed while moving files into place (${safeMessage(e)}), and everything was put back.`)
  }
}
