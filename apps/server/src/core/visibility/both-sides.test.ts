import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql, type Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { migrations } from '../db/migrations/index.ts'
import { openDatabase } from '../db/open.ts'
import { createVisibility, Refused, type Viewer } from './visibility.ts'

// Made-up tables for `also`: a `pair` links two `side`s and a `place`, and is seen only when each it names is, as a
// Transfer is with its debit, its credit and the Account it goes into (TXN-18). A pair with no other side names none.
interface Tables {
  side: { id: string; owner_id: string | null; private: number; held_for: string | null }
  place: { id: string; owner_id: string | null; private: number }
  pair: { id: string; one_id: string; other_id: string | null; place_id: string }
}

const asha: Viewer = { personId: 'asha', role: 'full', guardianOf: [] }
const ravi: Viewer = { personId: 'ravi', role: 'full', guardianOf: [] }

async function start() {
  const db = await openDatabase({
    dataDir: mkdtempSync(join(tmpdir(), 'almirah-')),
    version: '1.0.0',
    migrations: {
      ...migrations,
      '9999_pairs': {
        up: async (db: Kysely<unknown>) => {
          await sql`create table side (id text primary key, owner_id text, private integer not null default 0, held_for text)`.execute(db)
          await sql`create table place (id text primary key, owner_id text, private integer not null default 0)`.execute(db)
          await sql`insert into place values ('open-place', null, 0), ('ravi-place', 'ravi', 1)`.execute(db)
          await sql`create table pair (id text primary key, one_id text not null references side (id), other_id text unique references side (id), place_id text not null references place (id))`.execute(db)
          await sql`insert into side values ('open', null, 0, null), ('open-too', null, 0, null), ('open-three', null, 0, null), ('ravi-private', 'ravi', 1, null), ('held-for-ravi', 'ravi', 1, 'ravi')`.execute(db)
          await sql`insert into pair values ('open-pair', 'open', 'open-too', 'open-place'), ('half-private', 'ravi-private', 'open', 'open-place'), ('half-held', 'held-for-ravi', 'open-three', 'open-place'),
            ('one-sided', 'open-too', null, 'open-place'), ('one-sided-private', 'ravi-private', null, 'open-place'), ('into-private', 'open-three', null, 'ravi-place')`.execute(db)
        },
      },
    },
  })
  const visibility = createVisibility(db)
  visibility.declare({
    side: { owner: 'owner_id', private: 'private', heldFor: 'held_for', example: {} },
    place: { owner: 'owner_id', private: 'private', example: {} },
    pair: { inherits: 'side', via: 'one_id', also: [{ inherits: 'side', via: 'other_id' }, { inherits: 'place', via: 'place_id' }], example: {} },
  })
  const as = (viewer: Viewer) => visibility.scoped<Tables>(viewer)
  const ids = async (viewer: Viewer) => (await as(viewer).selectFrom('pair').select('id').orderBy('id').execute()).map((row) => row.id)
  return { as, ids }
}

test('a record that inherits from several records is seen only by a Viewer who sees each; one it names none of asks nothing (TXN-18)', async () => {
  const { ids } = await start()
  expect(await ids(ravi)).toEqual(['half-held', 'half-private', 'into-private', 'one-sided', 'one-sided-private', 'open-pair'])
  // Asha sees neither Ravi's Private side nor his Private place: nothing that names one is there for her.
  expect(await ids(asha)).toEqual(['one-sided', 'open-pair'])
})

test('a Viewer who sees one side cannot add, change or delete a record whose other side they cannot see', async () => {
  const { as } = await start()
  await expect(as(asha).insert('pair', { id: 'new', one_id: 'open-too', other_id: 'ravi-private', place_id: 'open-place' })).rejects.toThrow(Refused)
  await expect(as(asha).insert('pair', { id: 'new', one_id: 'open-too', other_id: null, place_id: 'ravi-place' })).rejects.toThrow(Refused)
  expect(await as(asha).update('pair', 'half-private', { other_id: 'open-too' })).toBe(false)
  expect(await as(asha).delete('pair', 'half-private')).toBe(false)
})

test("hidesAny counts a record whose other side is hidden, but not one whose other side is held for someone else (TXN-7)", async () => {
  const { as } = await start()
  expect(await as(asha).hidesAny('pair')).toBe(true)
  const onlyHeld = await start()
  for (const id of ['half-private', 'one-sided-private', 'into-private']) await onlyHeld.as(ravi).delete('pair', id)
  expect(await onlyHeld.as(asha).hidesAny('pair')).toBe(false)
})

test('a record that would clash with a hidden one on a unique column is refused exactly as one naming a hidden record is, never told apart', async () => {
  const { as } = await start()
  // `open` is the other side of Ravi's half-private pair, which Asha cannot see.
  const clash = as(asha).insert('pair', { id: 'new', one_id: 'open-too', other_id: 'open', place_id: 'open-place' })
  await expect(clash).rejects.toThrow(Refused)
  await expect(clash).rejects.toThrow('You can only add or change records you can see.')
})
