import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql, type Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { migrations } from '../db/migrations/index.ts'
import { openDatabase } from '../db/open.ts'
import { createVisibility, type Viewer } from './visibility.ts'

// `alsoSeen` and `linked`, for a rule that must tell nobody of a record they cannot see, such as a Bill shown paid by a
// payment (ADR 0014). Made-up `place`s, a `thing` on each, and a `link` between two things. Asha and Ravi are Full Members;
// Kavi is Limited, Asha his Guardian; Meera left.
interface Tables {
  place: { id: string; owner_id: string | null; private: number }
  thing: { id: string; place_id: string }
  link: { id: string; one_id: string; other_id: string }
}

async function start() {
  const db = await openDatabase({
    dataDir: mkdtempSync(join(tmpdir(), 'almirah-')),
    version: '1.0.0',
    migrations: {
      ...migrations,
      '9999_places': {
        up: async (db: Kysely<unknown>) => {
          for (const [id, role, left] of [['asha', 'full', null], ['ravi', 'full', null], ['kavi', 'limited', null], ['meera', 'limited', '2026-01-01']]) {
            await sql`insert into person (id, name) values (${id}, ${id})`.execute(db)
            await sql`insert into member (id, name, email, "emailVerified", "createdAt", "updatedAt", "personId", role, left_at) values (${id}, ${id}, ${`${id}@example.test`}, 1, '2026-01-01', '2026-01-01', ${id}, ${role}, ${left})`.execute(db)
          }
          await sql`insert into guardian values ('g1', 'kavi', 'asha')`.execute(db)
          await sql`create table place (id text primary key, owner_id text, private integer not null default 0)`.execute(db)
          await sql`insert into place values ('almirah', null, 0), ('almirah-too', null, 0), ('asha-open', 'asha', 0), ('asha-private', 'asha', 1), ('asha-private-too', 'asha', 1), ('kavi-own', 'kavi', 0), ('meera-own', 'meera', 0)`.execute(db)
          await sql`create table thing (id text primary key, place_id text not null references place (id))`.execute(db)
          await sql`insert into thing select 'on-' || id, id from place`.execute(db)
          await sql`create table link (id text primary key, one_id text not null references thing (id), other_id text not null references thing (id))`.execute(db)
          await sql`insert into link values ('almirah-to-private', 'on-almirah', 'on-asha-private')`.execute(db)
        },
      },
    },
  })
  const visibility = createVisibility(db)
  visibility.declare({
    place: { owner: 'owner_id', private: 'private', example: {} },
    thing: { inherits: 'place', via: 'place_id', example: {} },
    link: { inherits: 'thing', via: 'one_id', also: [{ inherits: 'thing', via: 'other_id' }], example: {} },
  })
  const ravi: Viewer = { personId: 'ravi', role: 'full', guardianOf: [] }
  return visibility.scoped<Tables>(ravi)
}

test.each([
  ['on-almirah', ['on-almirah-too'], true],
  ['on-almirah', ['on-asha-open'], true],
  // Ravi sees the first and not Asha's Private place.
  ['on-almirah', ['on-asha-private'], false],
  // Kavi, a Limited Member, sees his own and not the Almirah's.
  ['on-kavi-own', ['on-almirah'], false],
  // Asha alone sees both (Meera, who left, counts for nothing).
  ['on-asha-private', ['on-asha-private-too'], true],
  ['on-asha-private', ['on-almirah', 'on-asha-open'], true],
  ['on-meera-own', ['on-almirah'], true],
  ['on-almirah', ['made-up-missing'], false],
])('everyone who sees %s also sees %j: %s', async (one, others, expected) => {
  const scoped = await start()
  expect(await scoped.transaction((write) => write.alsoSeen('thing', one, others.map((id) => ({ table: 'thing', id }))))).toBe(expected)
})

test('a rule finds the records linked to one, seen or not; their ids only (ADR 0014)', async () => {
  const scoped = await start()
  expect(await scoped.selectFrom('link').select('id').execute()).toEqual([])
  expect(await scoped.transaction((write) => write.linked('link', ['one_id', 'other_id'], 'on-almirah'))).toEqual(['almirah-to-private'])
  expect(await scoped.transaction((write) => write.linked('link', ['one_id'], 'on-asha-private'))).toEqual([])
})
