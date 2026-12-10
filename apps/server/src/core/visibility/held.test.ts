import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql, type Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { migrations } from '../db/migrations/index.ts'
import { openDatabase } from '../db/open.ts'
import { createVisibility, Refused, type Viewer } from './visibility.ts'

// Made-up tables for two declared properties: `proposal` can be held for one Person (`heldFor`), and `scrap_link`
// decides how a `scrap` it links to is seen (`governs`), as a proposed Account and a Capture behind a Transaction are.
interface Tables {
  proposal: { id: string; owner_id: string | null; private: number; held_for: string | null }
  proposal_line: { id: string; proposal_id: string }
  scrap: { id: string; owner_id: string | null; private: number }
  scrap_link: { id: string; proposal_id: string; scrap_id: string }
  note: { id: string; proposal_id: string; for_id: string | null }
}

const asha: Viewer = { personId: 'asha', role: 'full', guardianOf: [] }
const kiran: Viewer = { personId: 'kiran', role: 'limited', guardianOf: [] }
// Ravi is Kiran's Guardian.
const ravi: Viewer = { personId: 'ravi', role: 'full', guardianOf: ['kiran'] }

async function start() {
  const db = await openDatabase({
    dataDir: mkdtempSync(join(tmpdir(), 'almirah-')),
    version: '1.0.0',
    migrations: {
      ...migrations,
      '9999_held': {
        up: async (db: Kysely<unknown>) => {
          await sql`create table proposal (id text primary key, owner_id text, private integer not null default 0, held_for text)`.execute(db)
          await sql`create table proposal_line (id text primary key, proposal_id text not null references proposal (id))`.execute(db)
          await sql`create table scrap (id text primary key, owner_id text, private integer not null default 1)`.execute(db)
          await sql`create table scrap_link (id text primary key, proposal_id text not null references proposal (id), scrap_id text not null references scrap (id) on delete cascade)`.execute(db)
          await sql`insert into proposal values ('p-kiran', 'kiran', 1, 'kiran'), ('p-open', 'asha', 0, null)`.execute(db)
          await sql`insert into proposal_line values ('l-kiran', 'p-kiran'), ('l-open', 'p-open')`.execute(db)
          await sql`insert into scrap values ('s-kiran', 'kiran', 1), ('s-asha', 'asha', 1), ('s-asha-loose', 'asha', 1)`.execute(db)
          await sql`insert into scrap_link values ('k-kiran', 'p-kiran', 's-kiran'), ('k-asha', 'p-open', 's-asha')`.execute(db)
          await sql`create table note (id text primary key, proposal_id text not null references proposal (id), for_id text)`.execute(db)
          await sql`insert into note values ('n-open-for-asha', 'p-open', 'asha'), ('n-kiran-for-kiran', 'p-kiran', 'kiran'), ('n-kiran-for-ravi', 'p-kiran', 'ravi'), ('n-open-for-all', 'p-open', null)`.execute(db)
        },
      },
    },
  })
  const visibility = createVisibility(db)
  visibility.declare({
    proposal: { owner: 'owner_id', private: 'private', heldFor: 'held_for', example: {} },
    proposal_line: { inherits: 'proposal', via: 'proposal_id', example: {} },
    scrap: { owner: 'owner_id', private: 'private', example: {} },
    scrap_link: { inherits: 'proposal', via: 'proposal_id', governs: { table: 'scrap', via: 'scrap_id' }, example: {} },
    note: { inherits: 'proposal', via: 'proposal_id', heldFor: 'for_id', example: {} },
  })
  const as = (viewer: Viewer) => visibility.scoped<Tables>(viewer)
  const ids = async (viewer: Viewer, table: keyof Tables) => (await as(viewer).selectFrom(table).select('id').orderBy('id').execute()).map((row) => row.id)
  return { db, as, ids }
}

test('a record held for a Person is seen by that Person alone, with what inherits from it and what it governs: not by their Guardian, not by a Full Member', async () => {
  const { ids } = await start()
  expect(await ids(kiran, 'proposal')).toEqual(['p-kiran'])
  expect(await ids(kiran, 'proposal_line')).toEqual(['l-kiran'])
  expect(await ids(kiran, 'scrap')).toEqual(['s-kiran'])
  for (const viewer of [ravi, asha]) {
    expect(await ids(viewer, 'proposal')).toEqual(['p-open'])
    expect(await ids(viewer, 'proposal_line')).toEqual(['l-open'])
    expect(await ids(viewer, 'scrap_link')).not.toContain('k-kiran')
    expect(await ids(viewer, 'scrap')).not.toContain('s-kiran')
  }
})

test("someone else's held record is, to anyone else, no record at all: it cannot be changed or deleted, and hidesAny does not count it", async () => {
  const { as } = await start()
  expect(await as(ravi).update('proposal', 'p-kiran', {})).toBe(false)
  expect(await as(ravi).delete('proposal_line', 'l-kiran')).toBe(false)
  await expect(as(ravi).insert('proposal_line', { id: 'l-ravi', proposal_id: 'p-kiran' })).rejects.toThrow(Refused)
  // Asha, a Full Member, sees every record that is not held for someone else, so she is told nothing is hidden.
  expect(await as(asha).hidesAny('proposal')).toBe(false)
  expect(await as(asha).hidesAny('proposal_line')).toBe(false)
  // A record that is only Private is still counted.
  await as(kiran).insert('proposal', { id: 'p-kiran-private', owner_id: 'kiran', private: 1, held_for: null })
  expect(await as(asha).hidesAny('proposal')).toBe(true)
})

test('only that Person can hold a record for themselves, and only they can let it go; then the usual rule applies', async () => {
  const { as, ids } = await start()
  await expect(as(asha).insert('proposal', { id: 'p-for-ravi', owner_id: 'asha', private: 1, held_for: 'ravi' })).rejects.toThrow(Refused)
  await expect(as(asha).update('proposal', 'p-open', { held_for: 'asha' })).rejects.toThrow(Refused)
  expect(await as(kiran).update('proposal', 'p-kiran', { held_for: null })).toBe(true)
  // Now an ordinary Private record of Kiran's, which her Guardian sees.
  expect(await ids(ravi, 'proposal')).toContain('p-kiran')
})

test('a record a link governs is seen exactly when the link is, whatever its own Private says, and follows it when it changes', async () => {
  const { as, ids } = await start()
  // Asha's own Private scrap, linked to an open proposal: Ravi sees it. Her unlinked Private scrap he does not.
  expect(await ids(ravi, 'scrap')).toEqual(['s-asha'])
  await as(asha).update('proposal', 'p-open', { private: 1 })
  expect(await ids(ravi, 'scrap')).toEqual([])
  expect(await ids(asha, 'scrap')).toEqual(['s-asha', 's-asha-loose'])
})

test('deleting a record a link governs removes the link, and a link to a shared record does not block it', async () => {
  const { as, db } = await start()
  expect(await as(asha).delete('scrap', 's-asha')).toBe(true)
  expect((await sql<{ id: string }>`select id from scrap_link`.execute(db)).rows).toEqual([{ id: 'k-kiran' }])
})

test('an inheriting record held for a Person is seen by that Person alone, and only while they can see what it inherits from, as a Review item is (APP-12)', async () => {
  const { as, ids } = await start()
  expect(await ids(asha, 'note')).toEqual(['n-open-for-all', 'n-open-for-asha'])
  // Ravi sees the open proposal, but not the note held for Asha on it, nor the one held for him on a proposal he cannot see.
  expect(await ids(ravi, 'note')).toEqual(['n-open-for-all'])
  expect(await ids(kiran, 'note')).toEqual(['n-kiran-for-kiran'])
  // A note is held only by the Person it is for, as they add it.
  await expect(as(ravi).insert('note', { id: 'n-new', proposal_id: 'p-open', for_id: 'asha' })).rejects.toThrow(Refused)
  await as(asha).insert('note', { id: 'n-new', proposal_id: 'p-open', for_id: 'asha' })
  expect(await ids(asha, 'note')).toContain('n-new')
  // Held for someone, it is never counted as hidden.
  expect(await as(asha).hidesAny('note')).toBe(false)
})
