import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql, type Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { migrations } from '../db/migrations/index.ts'
import { openDatabase } from '../db/open.ts'
import { createVisibility, Refused, type Viewer } from './visibility.ts'

// A shared record seen only through the records that use it, as a Payee is seen through Transactions (CAT-1, spec Data):
// `name` is the Almirah's and held for the Member who made it; `spend` inherits from `pot` (owned, may be Private) and
// governs `name` through a column that may be null.
interface Tables {
  name: { id: string; label: string; held_for: string | null }
  pot: { id: string; owner_id: string; private: number }
  spend: { id: string; pot_id: string; name_id: string | null; spelling_id: string | null }
  spelling: { id: string; name_id: string; raw: string }
}

const asha: Viewer = { personId: 'asha', role: 'full', guardianOf: [] }
const ravi: Viewer = { personId: 'ravi', role: 'full', guardianOf: [] }

async function start() {
  const db = await openDatabase({
    dataDir: mkdtempSync(join(tmpdir(), 'almirah-')),
    version: '1.0.0',
    migrations: {
      ...migrations,
      '9999_seen_through': {
        up: async (db: Kysely<unknown>) => {
          await sql`create table name (id text primary key, label text not null, held_for text)`.execute(db)
          await sql`create table pot (id text primary key, owner_id text not null, private integer not null)`.execute(db)
          await sql`create table spend (id text primary key, pot_id text not null references pot (id), name_id text references name (id), spelling_id text)`.execute(db)
          await sql`create table spelling (id text primary key, name_id text not null references name (id), raw text not null)`.execute(db)
          await sql`insert into name values ('n-private', 'Made-up clinic', null), ('n-shared', 'Made-up grocer', null), ('n-loose', 'Made-up loose', null)`.execute(db)
          await sql`insert into pot values ('p-private', 'asha', 1), ('p-open', 'asha', 0)`.execute(db)
          await sql`insert into spend values ('s-private', 'p-private', 'n-private', null), ('s-shared', 'p-open', 'n-shared', 'w-open'), ('s-none', 'p-open', null, null), ('s-private-grocer', 'p-private', 'n-shared', 'w-private')`.execute(db)
          await sql`insert into spelling values ('w-open', 'n-shared', 'MADE-UP GROCER 1'), ('w-private', 'n-shared', 'MADE-UP GROCER 2'), ('w-loose', 'n-shared', 'MADE-UP GROCER 3')`.execute(db)
        },
      },
    },
  })
  const visibility = createVisibility(db)
  visibility.declare({
    name: { owner: null, heldFor: 'held_for', example: {} },
    pot: { owner: 'owner_id', private: 'private', example: {} },
    spend: { inherits: 'pot', via: 'pot_id', governs: [{ table: 'name', via: 'name_id' }, { table: 'spelling', via: 'spelling_id' }], example: {} },
    spelling: { inherits: 'name', via: 'name_id', example: {} },
  })
  return visibility
}

const labels = async (visibility: Awaited<ReturnType<typeof start>>, viewer: Viewer) =>
  (await visibility.scoped<Tables>(viewer).selectFrom('name').select('label').orderBy('label').execute()).map((row) => row.label)

test('a shared record used only by a Private record is seen by nobody else; one nothing uses follows its own rule, even beside a use that names none', async () => {
  const visibility = await start()
  expect(await labels(visibility, asha)).toEqual(['Made-up clinic', 'Made-up grocer', 'Made-up loose'])
  expect(await labels(visibility, ravi)).toEqual(['Made-up grocer', 'Made-up loose'])
})

test('a new shared record is held for the Member who made it until a record they write uses it; then whoever sees that use sees it', async () => {
  const visibility = await start()
  const write = visibility.scoped<Tables>(asha)
  await expect(write.insert('name', { id: 'n-new', label: 'Made-up new', held_for: 'ravi' })).rejects.toThrow(Refused)
  await write.insert('name', { id: 'n-new', label: 'Made-up new', held_for: 'asha' })
  expect(await labels(visibility, ravi)).not.toContain('Made-up new')
  await write.update('spend', 's-shared', { name_id: 'n-new' })
  expect(await labels(visibility, ravi)).toContain('Made-up new')
  // And the one it no longer uses is still used by a Private record of Asha's, so to Ravi it is gone.
  expect(await labels(visibility, ravi)).not.toContain('Made-up grocer')
})

test('a record governed by more than one link is seen through each: a spelling only a Private record uses stays hidden, though its name is seen', async () => {
  const visibility = await start()
  const spellings = async (viewer: Viewer) => (await visibility.scoped<Tables>(viewer).selectFrom('spelling').select('raw').orderBy('raw').execute()).map((row) => row.raw)
  expect(await spellings(asha)).toEqual(['MADE-UP GROCER 1', 'MADE-UP GROCER 2', 'MADE-UP GROCER 3'])
  // Ravi sees the grocer, the spelling his records carry, and one nothing carries; not the one on Asha's Private record.
  expect(await spellings(ravi)).toEqual(['MADE-UP GROCER 1', 'MADE-UP GROCER 3'])
})

test('"as visible to you" counts a hidden shared record, though some uses name none (APP-10)', async () => {
  const visibility = await start()
  // n-private is used only by Asha's Private record; s-none, beside it, names no record at all.
  expect(await visibility.scoped<Tables>(ravi).hidesAny('name')).toBe(true)
})
