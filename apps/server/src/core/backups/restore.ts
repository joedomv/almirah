import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import SQLite from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import { newId } from '../db/id.ts'
import type { Database } from '../db/open.ts'
import { SafeError } from '../safe-error.ts'
import { ALMIRAH, createSecrets } from '../secrets/secrets.ts'
import { snapshotsOn } from './backups.ts'
import { createRclone, inSafe } from './rclone.ts'

export interface RestoreOptions {
  dataDir: string
  keysDir: string
  /** The target, as a remote in the operator's rclone config: `remote:folder` (OPS-24). */
  from: string
  /** The operator's rclone config file holding that remote. Left out, rclone's own default. */
  rcloneConfig?: string
  /** `YYYY-MM-DD` in the Almirah's time zone: that day's newest snapshot. Left out, the newest of all. */
  date?: string
  /** OPS-25: only with this is an existing database replaced. It is kept aside, not deleted. */
  force?: boolean
  password: string
  rclone: string
  timeoutMs?: number
  log: (line: string) => void
}

/**
 * `almirah restore` (OPS-24 to OPS-26): rebuilds `data/` and `keys/` from a snapshot on a target. Everything is downloaded
 * and checked in a folder beside the data first; only then are the files moved into place, by renames, which are undone
 * if one fails. So a restore that fails leaves the data folder as it found it.
 */
export async function restore({ dataDir, keysDir, from, rcloneConfig, date, force = false, password, rclone: bin, timeoutMs = 60 * 60_000, log }: RestoreOptions) {
  const keyFile = join(keysDir, 'master.key')
  if (!force && (existsSync(join(dataDir, 'almirah.db')) || existsSync(keyFile))) {
    throw new SafeError(`${dataDir} already holds a database, or ${keysDir} a key. Restoring replaces them: run it again with --force to do that.`)
  }
  const rclone = createRclone({ bin, timeoutMs })
  const env = await rclone.operator(from, password, rcloneConfig)
  // Only finished Snapshots (review finding 5). A wrong password lists nothing.
  const { complete } = await snapshotsOn(rclone.run, env).catch(() => ({ complete: [] as string[] }))
  const names = complete.filter((name) => !date || name.startsWith(`${date}T`)).sort()
  const name = names.at(-1)
  if (!name) throw new SafeError(`No snapshot ${date ? `of ${date} ` : ''}was found on ${from}. Check the target, the date and the backup password.`)
  log(`Restoring the snapshot taken at ${name}.`)

  mkdirSync(dataDir, { recursive: true })
  const staged = join(dataDir, `.restore-${newId()}`)
  try {
    await rclone.run(['copy', inSafe(`snapshots/${name}`), join(staged, 'snapshot')], env)
    await rclone.run(['copy', inSafe('documents'), join(staged, 'documents')], env).catch(() => log('The target holds no Documents.'))
    const key = readFileSync(join(staged, 'snapshot', 'master.key'))
    const missing = await checked(join(staged, 'snapshot', 'almirah.db'), key, join(staged, 'documents'))
    if (missing) log(`${missing} Documents could not be restored: no whole copy of their files was on the target.`)
    moveIntoPlace({ staged, dataDir, keysDir, keyFile, key, force, log })
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
  log('Restored. Start the Almirah: Members sign in with their passwords as before.')
}

/** Checks the snapshot before anything is replaced: its key opens its secrets, and each Document's file is whole. Returns how many are missing. */
async function checked(databaseFile: string, key: Buffer, documentsDir: string) {
  if (key.length !== 32) throw new SafeError('The snapshot\'s master key is damaged.')
  const db = new Kysely<Database>({ dialect: new SqliteDialect({ database: new SQLite(databaseFile, { readonly: true }) }) })
  try {
    const sqlite = new SQLite(databaseFile, { readonly: true })
    const integrity = sqlite.pragma('integrity_check', { simple: true })
    sqlite.close()
    if (integrity !== 'ok') throw new SafeError('The snapshot\'s database is damaged.')
    // The cookie-signing secret exists from the first start: if it decrypts, so will the rest (OPS-26).
    await createSecrets({ db, masterKey: key }).get('auth-secret', ALMIRAH).catch(() => {
      throw new SafeError('The snapshot\'s master key does not open its secrets.')
    })
    const hashes = (await db.selectFrom('document').select('hash').distinct().execute()).map((row) => row.hash)
    let missing = 0
    for (const hash of hashes) {
      const file = join(documentsDir, hash.slice(0, 2), hash)
      const whole = existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === hash
      if (!whole) {
        rmSync(file, { force: true })
        missing++
      }
    }
    return missing
  } finally {
    await db.destroy()
  }
}

/**
 * The last step: renames on one disk. With `force`, what the data folder held is first moved aside into
 * `.before-restore-<id>`. Any rename that fails undoes those before it.
 */
function moveIntoPlace({ staged, dataDir, keysDir, keyFile, key, force, log }: { staged: string; dataDir: string; keysDir: string; keyFile: string; key: Buffer; force: boolean; log: (line: string) => void }) {
  const done: [string, string][] = []
  const move = (from: string, to: string) => {
    renameSync(from, to)
    done.push([from, to])
  }
  mkdirSync(keysDir, { recursive: true })
  const keyAside = `${keyFile}.${newId()}.part`
  writeFileSync(keyAside, key, { mode: 0o400, flag: 'wx' })
  try {
    if (force) {
      const before = join(dataDir, `.before-restore-${newId()}`)
      const old = readdirSync(dataDir).filter((entry) => !entry.startsWith('.restore-') && !entry.startsWith('.before-restore-'))
      if (old.length) {
        mkdirSync(before)
        for (const entry of old) move(join(dataDir, entry), join(before, entry))
        log(`What ${dataDir} held before is kept in ${before}. Delete it once the Almirah works.`)
      }
    }
    move(join(staged, 'snapshot', 'almirah.db'), join(dataDir, 'almirah.db'))
    if (existsSync(join(staged, 'documents'))) move(join(staged, 'documents'), join(dataDir, 'documents'))
    renameSync(keyAside, keyFile)
  } catch (e) {
    for (const [from, to] of done.reverse()) renameSync(to, from)
    rmSync(keyAside, { force: true })
    throw e
  }
}
