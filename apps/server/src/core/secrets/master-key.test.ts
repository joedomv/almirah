import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { openDatabase } from '../db/open.ts'
import { loadMasterKey } from './master-key.ts'

const tempDir = () => mkdtempSync(join(tmpdir(), 'almirah-'))

test('the first start writes a 32-byte master key with mode 0400 (OPS-9)', () => {
  const keysDir = join(tempDir(), 'keys')
  const key = loadMasterKey({ keysDir, dataDir: tempDir() })

  const file = join(keysDir, 'master.key')
  expect(key).toHaveLength(32)
  expect(readFileSync(file).equals(key)).toBe(true)
  expect(statSync(file).mode & 0o777).toBe(0o400)
})

test('a later start reads the same key back', () => {
  const keysDir = tempDir()
  const dataDir = tempDir()
  const first = loadMasterKey({ keysDir, dataDir })
  expect(loadMasterKey({ keysDir, dataDir }).equals(first)).toBe(true)
})

test('a database with no master key is refused, and no new key is written (OPS-13)', async () => {
  const keysDir = tempDir()
  const dataDir = tempDir()
  await (await openDatabase({ dataDir, version: '1.0.0' })).destroy()

  expect(() => loadMasterKey({ keysDir, dataDir })).toThrow(/master key.*missing.*restore/is)
  expect(readdirSync(keysDir)).toEqual([])
})

test('a master key of the wrong size is refused', () => {
  const keysDir = tempDir()
  writeFileSync(join(keysDir, 'master.key'), Buffer.alloc(16))
  expect(() => loadMasterKey({ keysDir, dataDir: tempDir() })).toThrow(/32 bytes/)
})

test('the server will not start on a database with no master key (OPS-13)', async () => {
  const keysDir = tempDir()
  const dataDir = tempDir()
  await (await openDatabase({ dataDir, version: '1.0.0' })).destroy()

  const run = spawnSync(process.execPath, [join(import.meta.dirname, '../../main.ts')], {
    env: { ...process.env, DATA_DIR: dataDir, KEYS_DIR: keysDir, PORT: '0' },
    encoding: 'utf8',
    timeout: 20_000,
  })

  expect(run.status).toBe(1)
  expect(run.stderr).toMatch(/master key/i)
  expect(existsSync(join(keysDir, 'master.key'))).toBe(false)
})
