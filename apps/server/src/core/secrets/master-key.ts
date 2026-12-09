import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface MasterKeyOptions {
  /** The folder that holds `master.key`, kept apart from the data (ADR 0007). */
  keysDir: string
  /** The folder that holds `almirah.db`. Call this before the database is opened. */
  dataDir: string
}

/**
 * Reads the master key, or writes a new one on a first start (OPS-9).
 * Refuses to write one beside an existing database, whose secrets it could never read (OPS-13).
 */
export function loadMasterKey({ keysDir, dataDir }: MasterKeyOptions): Buffer {
  const file = join(keysDir, 'master.key')
  if (existsSync(file)) {
    const key = readFileSync(file)
    if (key.length !== 32) throw new Error(`The master key at ${file} must be 32 bytes, and it is ${key.length}.`)
    return key
  }
  if (existsSync(join(dataDir, 'almirah.db'))) {
    throw new Error(
      `The master key at ${file} is missing, but ${dataDir} already holds a database. ` +
        'Almirah will not make a new key, because it could not read the secrets already saved. ' +
        'Put the key back, or restore from a backup.',
    )
  }
  const key = randomBytes(32)
  mkdirSync(keysDir, { recursive: true })
  writeFileSync(file, key, { mode: 0o400, flag: 'wx' })
  return key
}
