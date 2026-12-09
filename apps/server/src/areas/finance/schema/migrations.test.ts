import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from 'kysely'
import { expect, test } from 'vitest'
import { migrations } from '../../../app.ts'
import { openDatabase } from '../../../core/db/open.ts'

test("a server set up before Finance keeps its Members' passwords when `account` becomes the table of Accounts", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))
  const upTo0005 = Object.fromEntries(Object.entries(migrations).filter(([name]) => name < '0006'))
  const old = await openDatabase({ dataDir, version: '1.0.0', migrations: upTo0005 })
  await sql`insert into person (id, name) values ('p1', 'Asha Example')`.execute(old)
  await sql`insert into member (id, name, email, "emailVerified", "createdAt", "updatedAt", "personId", role)
    values ('m1', 'Asha Example', 'asha@example.test', 1, '2026-01-01', '2026-01-01', 'p1', 'full')`.execute(old)
  await sql`insert into account (id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt")
    values ('c1', 'm1', 'credential', 'm1', 'made-up-hash', '2026-01-01', '2026-01-01')`.execute(old)
  await old.destroy()

  const db = await openDatabase({ dataDir, version: '1.1.0', migrations })
  expect((await sql<{ password: string }>`select password from credential where "userId" = 'm1'`.execute(db)).rows).toEqual([{ password: 'made-up-hash' }])
  expect((await sql`select * from account`.execute(db)).rows).toEqual([])
})

test('the database itself refuses a Private Account owned by the Almirah (HH-22)', async () => {
  const db = await openDatabase({ dataDir: mkdtempSync(join(tmpdir(), 'almirah-')), version: '1.0.0', migrations })
  const insert = sql`insert into account (id, name, kind, currency, owner_id, private) values ('a1', 'Made-up', 'cash', 'INR', null, 1)`.execute(db)
  await expect(insert).rejects.toThrow(/CHECK constraint failed/)
})
