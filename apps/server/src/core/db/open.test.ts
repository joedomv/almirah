import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SQLite from 'better-sqlite3'
import { sql } from 'kysely'
import type { Migration } from 'kysely/migration'
import { expect, test } from 'vitest'
import { openDatabase } from './open.ts'
import { migrations } from './migrations/index.ts'

const tempDir = () => mkdtempSync(join(tmpdir(), 'almirah-'))

const addsNotes: Migration = {
  up: async (db) => {
    await db.schema.createTable('notes').addColumn('body', 'text').execute()
  },
}
const fails: Migration = {
  up: async () => {
    throw new Error('made-up failure')
  },
}

test('a pending migration runs on start, after a snapshot to pre-upgrade/ (OPS-28)', async () => {
  const dataDir = tempDir()
  await (await openDatabase({ dataDir, version: '1.0.0' })).destroy()

  const db = await openDatabase({ dataDir, version: '1.1.0', migrations: { ...migrations, '9999_notes': addsNotes } })
  await sql`insert into notes (body) values ('hello')`.execute(db)
  await db.destroy()

  const [snapshot] = readdirSync(join(dataDir, 'pre-upgrade'))
  const before = new SQLite(join(dataDir, 'pre-upgrade', snapshot!), { readonly: true })
  expect(before.prepare("select value from meta where key = 'server_version'").pluck().get()).toBe('1.0.0')
  expect(before.prepare("select count(*) from sqlite_master where name = 'notes'").pluck().get()).toBe(0)
})

test('starting with nothing pending takes no snapshot', async () => {
  const dataDir = tempDir()
  await (await openDatabase({ dataDir, version: '1.0.0' })).destroy()
  await (await openDatabase({ dataDir, version: '1.0.0' })).destroy()
  expect(readdirSync(dataDir)).not.toContain('pre-upgrade')
})

test('a failing migration stops the start and names the snapshot, which stays in place (OPS-28)', async () => {
  const dataDir = tempDir()
  await (await openDatabase({ dataDir, version: '1.0.0' })).destroy()

  const start = openDatabase({ dataDir, version: '1.1.0', migrations: { ...migrations, '9999_fails': fails } })
  await expect(start).rejects.toThrow(/9999_fails.*made-up failure/)

  const [snapshot] = readdirSync(join(dataDir, 'pre-upgrade'))
  await expect(start).rejects.toThrow(join(dataDir, 'pre-upgrade', snapshot!))
})

test('a database written by a newer version is refused and left untouched (OPS-29)', async () => {
  const dataDir = tempDir()
  await (await openDatabase({ dataDir, version: '2.0.0', migrations: { ...migrations, '9999_notes': addsNotes } })).destroy()

  await expect(openDatabase({ dataDir, version: '1.0.0' })).rejects.toThrow(/newer version/)

  const db = await openDatabase({ dataDir, version: '2.0.0', migrations: { ...migrations, '9999_notes': addsNotes } })
  expect(readdirSync(dataDir)).not.toContain('pre-upgrade')
  await db.destroy()
})

test('a database last opened by a newer version is refused, even with the same migrations, and keeps its version (OPS-29)', async () => {
  const dataDir = tempDir()
  await (await openDatabase({ dataDir, version: '1.10.0' })).destroy()

  await expect(openDatabase({ dataDir, version: '1.9.4' })).rejects.toThrow(/newer version/)

  const db = await openDatabase({ dataDir, version: '1.10.0' })
  expect((await db.selectFrom('meta').select('value').where('key', '=', 'server_version').executeTakeFirstOrThrow()).value).toBe('1.10.0')
  await db.destroy()
  await (await openDatabase({ dataDir, version: '1.10.1' })).destroy() // a newer one is fine
})
