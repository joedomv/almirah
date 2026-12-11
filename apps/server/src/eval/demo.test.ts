import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import pkg from '../../package.json' with { type: 'json' }
import { migrations } from '../app.ts'
import { holdDataLock } from '../core/db/lock.ts'
import { openDatabase } from '../core/db/open.ts'
import { isDemo } from '../core/demo.ts'
import { loadDemo } from './demo.ts'
import { seed } from './synthetic.ts'

// `almirah demo` (review findings 1 and 4): the Synthetic Almirah is built in a staging database and moved into place only
// once complete, marked as a demo; a failure leaves nothing behind, and the data folder's lock is free on every way out.

const folders = () => {
  const root = mkdtempSync(join(tmpdir(), 'almirah-demo-'))
  return { dataDir: join(root, 'data'), keysDir: join(root, 'keys') }
}
const lockIsFree = (dataDir: string) => holdDataLock(dataDir, 'demo').release()
const members = async (dataDir: string) => {
  const db = await openDatabase({ dataDir, version: pkg.version, migrations })
  try {
    return { count: (await db.selectFrom('member').select('id').execute()).length, demo: await isDemo(db) }
  } finally {
    await db.destroy()
  }
}

test('it loads a fresh data folder, marked as a demo, with a password made for each Member; a second run is refused and changes nothing', async () => {
  const dirs = folders()
  const { passwords } = await loadDemo(dirs)
  expect(Object.keys(passwords)).toEqual(seed.people.map((person) => person.key))
  expect(await members(dirs.dataDir)).toEqual({ count: seed.people.length, demo: true })
  expect(readdirSync(dirs.dataDir).filter((name) => name.startsWith('.demo'))).toEqual([])
  lockIsFree(dirs.dataDir)

  await expect(loadDemo(dirs)).rejects.toThrow('already has a Member')
  expect(await members(dirs.dataDir)).toEqual({ count: seed.people.length, demo: true })
  lockIsFree(dirs.dataDir)
})

test('a load that fails part way leaves no database, no staging and a free lock', async () => {
  const dirs = folders()
  const broken = { ...seed, transactions: [{ ...seed.transactions[0]!, amount: 'not an amount' }] }
  await expect(loadDemo({ ...dirs, data: broken })).rejects.toThrow('Not an amount')
  expect(existsSync(join(dirs.dataDir, 'almirah.db'))).toBe(false)
  expect(readdirSync(dirs.dataDir).filter((name) => name.startsWith('.demo'))).toEqual([])
  lockIsFree(dirs.dataDir)
})
