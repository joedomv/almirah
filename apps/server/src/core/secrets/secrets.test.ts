import { randomBytes } from 'node:crypto'
import { cpSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { openDatabase } from '../db/open.ts'
import { loadMasterKey } from './master-key.ts'
import { ALMIRAH, createSecrets } from './secrets.ts'

const tempDir = () => mkdtempSync(join(tmpdir(), 'almirah-'))
// Built from pieces so the secrets scan does not take it for a real key.
const value = 'made-up-' + 'provider-key-' + 'for-tests'

test('a secret that was set can be read back by the server (OPS-10)', async () => {
  const db = await openDatabase({ dataDir: tempDir(), version: '1.0.0' })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })

  await secrets.set('anthropic-api-key', ALMIRAH, value)

  expect(await secrets.get('anthropic-api-key', ALMIRAH)).toBe(value)
  expect(await secrets.get('openai-api-key', ALMIRAH)).toBeUndefined()
})

test('setting a secret again replaces it', async () => {
  const db = await openDatabase({ dataDir: tempDir(), version: '1.0.0' })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })

  await secrets.set('anthropic-api-key', ALMIRAH, 'made-up-old')
  await secrets.set('anthropic-api-key', ALMIRAH, value)

  expect(await secrets.get('anthropic-api-key', ALMIRAH)).toBe(value)
  expect(await secrets.names(ALMIRAH)).toEqual(['anthropic-api-key'])
})

test('each owner has their own secrets', async () => {
  const db = await openDatabase({ dataDir: tempDir(), version: '1.0.0' })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })

  await secrets.set('pdf-password', 'member-asha', value)

  expect(await secrets.get('pdf-password', 'member-ravi')).toBeUndefined()
  expect(await secrets.names('member-ravi')).toEqual([])
  expect(await secrets.names('member-asha')).toEqual(['pdf-password'])
})

test('a leaked copy of data/ alone cannot decrypt a secret (OPS-10, acceptance 3)', async () => {
  const dataDir = tempDir()
  const keysDir = tempDir()
  const masterKey = loadMasterKey({ keysDir, dataDir })
  const db = await openDatabase({ dataDir, version: '1.0.0' })
  await createSecrets({ db, masterKey }).set('anthropic-api-key', ALMIRAH, value)
  await db.destroy() // folds the write-ahead log into the database file

  const leaked = tempDir()
  cpSync(dataDir, leaked, { recursive: true })

  // Neither the value nor the key is anywhere in the folder.
  for (const name of readdirSync(leaked, { recursive: true, withFileTypes: true })) {
    if (!name.isFile()) continue
    const bytes = readFileSync(join(name.parentPath, name.name))
    expect(bytes.includes(value)).toBe(false)
    expect(bytes.includes(masterKey)).toBe(false)
  }
  // With the key absent the server will not make one up.
  expect(() => loadMasterKey({ keysDir: tempDir(), dataDir: leaked })).toThrow(/master key/i)
  // And any other key fails to decrypt instead of returning rubbish.
  const leakedDb = await openDatabase({ dataDir: leaked, version: '1.0.0' })
  await expect(createSecrets({ db: leakedDb, masterKey: randomBytes(32) }).get('anthropic-api-key', ALMIRAH)).rejects.toThrow()
})

test('an encrypted value moved to another name does not decrypt', async () => {
  const db = await openDatabase({ dataDir: tempDir(), version: '1.0.0' })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })
  await secrets.set('anthropic-api-key', ALMIRAH, value)

  await db.updateTable('secret').set({ name: 'openai-api-key' }).execute()

  await expect(secrets.get('openai-api-key', ALMIRAH)).rejects.toThrow()
})

test('a deleted secret is gone, and only for its owner (CAP-3)', async () => {
  const db = await openDatabase({ dataDir: tempDir(), version: '1.0.0' })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })
  await secrets.set('gmail-refresh-token', 'made-up-person-1', value)
  await secrets.set('gmail-refresh-token', 'made-up-person-2', value)

  await secrets.delete('gmail-refresh-token', 'made-up-person-1')

  expect(await secrets.get('gmail-refresh-token', 'made-up-person-1')).toBeUndefined()
  expect(await secrets.get('gmail-refresh-token', 'made-up-person-2')).toBe(value)
})

test('adding a secret keeps the first value: a second add, even at the same moment, changes nothing and says so (OPS-16)', async () => {
  const db = await openDatabase({ dataDir: tempDir(), version: '1.0.0' })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })

  const added = await Promise.all([secrets.add('backup-password', ALMIRAH, 'made-up-first'), secrets.add('backup-password', ALMIRAH, 'made-up-second')])

  expect(added).toEqual([true, false])
  expect(await secrets.get('backup-password', ALMIRAH)).toBe('made-up-first')
})
