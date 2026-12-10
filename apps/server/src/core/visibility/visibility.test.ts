import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expressionBuilder, sql, type Kysely, type KyselyPlugin } from 'kysely'
import { expect, test } from 'vitest'
import { migrations } from '../db/migrations/index.ts'
import { openDatabase } from '../db/open.ts'
import { createVisibility, Refused, type Viewer } from './visibility.ts'

// Made-up tables: `note` has an Owner and Private, `note_line` inherits from it, `diary` is declared nowhere.
interface Tables {
  note: { id: string; owner_id: string | null; private: number; body: string }
  note_line: { id: string; note_id: string; text: string }
  shared_thing: { id: string; body: string }
  diary: { id: string; body: string }
}

const asha: Viewer = { personId: 'asha', role: 'full', guardianOf: [] }
const ravi: Viewer = { personId: 'ravi', role: 'full', guardianOf: [] }
const kiran: Viewer = { personId: 'kiran', role: 'limited', guardianOf: [] }

async function start() {
  const db = await openDatabase({
    dataDir: mkdtempSync(join(tmpdir(), 'almirah-')),
    version: '1.0.0',
    migrations: {
      ...migrations,
      '9999_notes': {
        up: async (db: Kysely<unknown>) => {
          await sql`create table note (id text primary key, owner_id text, private integer not null default 0, body text not null)`.execute(db)
          await sql`create table note_line (id text primary key, note_id text not null references note (id), text text not null)`.execute(db)
          await sql`create table shared_thing (id text primary key, body text not null)`.execute(db)
          await sql`create table diary (id text primary key, body text not null)`.execute(db)
          await sql`insert into note values
            ('n-asha-private', 'asha', 1, 'made-up private note'),
            ('n-asha-open', 'asha', 0, 'made-up open note'),
            ('n-kiran-private', 'kiran', 1, 'made-up note of a child'),
            ('n-almirah', null, 0, 'made-up shared note')`.execute(db)
          await sql`insert into note_line values ('l1', 'n-asha-private', 'made-up private line'), ('l2', 'n-almirah', 'made-up shared line')`.execute(db)
          await sql`insert into shared_thing values ('s1', 'made-up shared thing')`.execute(db)
          await sql`insert into diary values ('d1', 'made-up diary')`.execute(db)
        },
      },
    },
  })
  const visibility = createVisibility(db)
  visibility.declare({
    note: { owner: 'owner_id', private: 'private', example: { body: 'made-up' } },
    note_line: { inherits: 'note', via: 'note_id', example: { text: 'made-up' } },
    shared_thing: { owner: null, internalUse: 'made-up: the server uses it for every Member' },
  })
  const as = (viewer: Viewer) => visibility.scoped<Tables>(viewer)
  const notes = async (viewer: Viewer) => (await as(viewer).selectFrom('note').select('id').orderBy('id').execute()).map((row) => row.id)
  return { visibility, as, notes }
}

test('the Owner sees their Private record; another Full Member sees only what is not Private (HH-21)', async () => {
  const { notes } = await start()
  expect(await notes(asha)).toEqual(['n-almirah', 'n-asha-open', 'n-asha-private'])
  expect(await notes(ravi)).toEqual(['n-almirah', 'n-asha-open'])
})

test('a Guardian sees their ward\'s Private record; nobody else does (HH-21, the seam #38 fills)', async () => {
  const { notes } = await start()
  expect(await notes({ ...ravi, guardianOf: ['kiran'] })).toEqual(['n-almirah', 'n-asha-open', 'n-kiran-private'])
  expect(await notes(ravi)).not.toContain('n-kiran-private')
})

test('a Limited Member sees only what they own, so nothing the Almirah owns (HH-21)', async () => {
  const { notes, as } = await start()
  expect(await notes(kiran)).toEqual(['n-kiran-private'])
  expect(await as(kiran).selectFrom('shared_thing').selectAll().execute()).toEqual([])
})

test('a table with no Owner column is owned by the Almirah: Full Members see it', async () => {
  const { as } = await start()
  expect(await as(ravi).selectFrom('shared_thing').select('id').execute()).toEqual([{ id: 's1' }])
})

test('a table that inherits is visible exactly when its parent record is (HH-24)', async () => {
  const { as } = await start()
  const lines = async (viewer: Viewer) => (await as(viewer).selectFrom('note_line').select('id').orderBy('id').execute()).map((row) => row.id)
  expect(await lines(asha)).toEqual(['l1', 'l2'])
  expect(await lines(ravi)).toEqual(['l2'])
})

test('a table with no declaration cannot be read through scoped(viewer) (HH-24)', async () => {
  const { as } = await start()
  await expect(as(asha).selectFrom('diary').selectAll().execute()).rejects.toThrow(/diary.*no visibility declaration/)
  // Core tables nobody declared, such as the secrets, are refused the same way.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the point: a table the types do not offer, because it has no declaration
  await expect(as(asha).selectFrom('secret' as never).selectAll().execute()).rejects.toThrow(/no visibility declaration/)
})

test('joins, subqueries, counts and totals are filtered the same way (HH-25)', async () => {
  const { as } = await start()
  const b = as(ravi)
  const joined = await b.selectFrom('note_line').innerJoin('note', 'note.id', 'note_line.note_id').select(['note.body']).execute()
  expect(joined).toEqual([{ body: 'made-up shared note' }])
  const aliased = await b.selectFrom('note_line as l').leftJoin('note as n', 'n.id', 'l.note_id').select(['l.id', 'n.body']).execute()
  expect(aliased).toEqual([{ id: 'l2', body: 'made-up shared note' }])
  const counted = await b.selectFrom('note').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow()
  expect(counted.n).toBe(2)
  const sub = await b
    .selectFrom('shared_thing')
    .select((eb) => eb.selectFrom('note').select((e) => e.fn.count<number>('note.id').as('n')).where('note.private', '=', 1).as('private_notes'))
    .executeTakeFirstOrThrow()
  expect(sub.private_notes).toBe(0)
  // An undeclared table is refused wherever it appears in the query.
  await expect(b.selectFrom('note').innerJoin('diary', 'diary.id', 'note.id').selectAll().execute()).rejects.toThrow(/no visibility declaration/)
  await expect(
    b.selectFrom('note').select((eb) => eb.selectFrom('diary').select('diary.body').limit(1).as('d')).execute(),
  ).rejects.toThrow(/no visibility declaration/)
})

test('raw SQL that could read a table is refused; harmless raw SQL is not', async () => {
  const { as } = await start()
  const b = as(ravi)
  await expect(b.selectFrom('note').select(sql<string>`(select body from diary)`.as('d')).execute()).rejects.toThrow(/raw SQL/)
  await expect(b.selectFrom(sql<{ id: string }>`note`.as('n')).selectAll().execute()).rejects.toThrow(/raw SQL/)
  await expect(b.selectFrom('note').innerJoin(sql<{ id: string }>`diary`.as('d'), 'd.id', 'note.id').selectAll().execute()).rejects.toThrow(/raw SQL/)
  await expect(b.selectFrom('note').select(sql<number>`'d1' in diary`.as('d')).execute()).rejects.toThrow(/raw SQL/)
  expect(await b.selectFrom('note').select(sql<string>`upper(note.id)`.as('up')).orderBy('id', 'desc').execute()).toEqual([{ up: 'N-ASHA-OPEN' }, { up: 'N-ALMIRAH' }])
})

test('hidesAny says whether the Viewer is missing something, and nothing else (APP-10)', async () => {
  const { as } = await start()
  expect(await as(ravi).hidesAny('note')).toBe(true)
  expect(await as({ ...asha, guardianOf: ['kiran'] }).hidesAny('note')).toBe(false)
  expect(await as(ravi).hidesAny('shared_thing')).toBe(false)
  await expect(as(ravi).hidesAny('diary')).rejects.toThrow(/no visibility declaration/)
})

test('a Viewer adds a record they can see', async () => {
  const { as, notes } = await start()
  await as(ravi).insert('note', { id: 'n-new', owner_id: 'ravi', private: 1, body: 'made-up' })
  expect(await notes(ravi)).toContain('n-new')
  expect(await notes(asha)).not.toContain('n-new')
})

test('only the Owner, or a Guardian of the Owner, can mark a record Private (HH-22)', async () => {
  const { as, notes } = await start()
  await expect(as(ravi).insert('note', { id: 'n-x', owner_id: 'asha', private: 1, body: 'made-up' })).rejects.toThrow(Refused)
  await expect(as(ravi).update('note', 'n-asha-open', { private: 1 })).rejects.toThrow(/Only its Owner, or a Guardian/)
  expect(await notes(ravi)).toEqual(['n-almirah', 'n-asha-open'])
  // The Guardian branch.
  await as({ ...ravi, guardianOf: ['kiran'] }).insert('note', { id: 'n-ward', owner_id: 'kiran', private: 1, body: 'made-up' })
  expect(await notes(kiran)).toContain('n-ward')
})

test('a record owned by the Almirah cannot be Private (HH-22, acceptance 8)', async () => {
  const { as, notes } = await start()
  await expect(as(asha).update('note', 'n-almirah', { private: 1 })).rejects.toThrow(/owned by the Almirah cannot be Private/)
  await expect(as(asha).insert('note', { id: 'n-y', owner_id: null, private: 1, body: 'made-up' })).rejects.toThrow(/owned by the Almirah cannot be Private/)
  // Nor by handing a Private record to the Almirah.
  await expect(as(asha).update('note', 'n-asha-private', { owner_id: null })).rejects.toThrow(/owned by the Almirah cannot be Private/)
  expect(await notes(ravi)).toEqual(['n-almirah', 'n-asha-open'])
})

test('a record the Viewer cannot see cannot be changed, and looks like it is not there', async () => {
  const { as, notes } = await start()
  expect(await as(ravi).update('note', 'n-asha-private', { private: 0 })).toBe(false)
  expect(await as(ravi).update('note', 'no-such-id', { body: 'x' })).toBe(false)
  expect(await notes(ravi)).toEqual(['n-almirah', 'n-asha-open'])
  expect(await as(asha).update('note', 'n-asha-private', { private: 0 })).toBe(true)
  expect(await notes(ravi)).toContain('n-asha-private')
})

test('a child record can only be added under a record the Viewer can see', async () => {
  const { as } = await start()
  await expect(as(ravi).insert('note_line', { id: 'l9', note_id: 'n-asha-private', text: 'made-up' })).rejects.toThrow(Refused)
  await as(asha).insert('note_line', { id: 'l9', note_id: 'n-asha-private', text: 'made-up' })
  expect(await as(asha).selectFrom('note_line').select('id').where('id', '=', 'l9').execute()).toHaveLength(1)
})

test('a Limited Member cannot add a record for someone else or for the Almirah', async () => {
  const { as } = await start()
  await expect(as(kiran).insert('note', { id: 'n-z', owner_id: null, private: 0, body: 'made-up' })).rejects.toThrow(Refused)
  await as(kiran).insert('note', { id: 'n-z', owner_id: 'kiran', private: 0, body: 'made-up' })
})

test('writes to an undeclared table are refused (HH-24)', async () => {
  const { as } = await start()
  await expect(as(asha).insert('diary', { id: 'd2', body: 'made-up' })).rejects.toThrow(/no visibility declaration/)
  await expect(as(asha).update('diary', 'd1', { body: 'made-up' })).rejects.toThrow(/no visibility declaration/)
})

test('the handle gives no way to the raw database (HH-23)', async () => {
  const { as } = await start()
  expect(Object.keys(as(asha)).sort()).toEqual(['alsoSeen', 'delete', 'hidesAny', 'insert', 'linked', 'selectFrom', 'transaction', 'update', 'viewer'])
})

test('a plugin added to a scoped query cannot undo the scoping: it runs before, never after', async () => {
  const { as } = await start()
  // A plugin that swaps the whole query for one over the bare table, as careless or hostile code in an Area might.
  const bare = (table: string): KyselyPlugin => ({
    transformQuery: () => expressionBuilder<any, any>().selectFrom(table).selectAll().toOperationNode(),
    transformResult: async ({ result }) => result,
  })
  const rows = await as(ravi).selectFrom('note').selectAll().withPlugin(bare('note')).execute()
  expect(rows.map((row) => row.id).sort()).toEqual(['n-almirah', 'n-asha-open'])
  await expect(as(ravi).selectFrom('note').selectAll().withPlugin(bare('diary')).execute()).rejects.toThrow(/no visibility declaration/)
})

test('a change to who owns a record, or to whether it is Private, needs the say of its Owner as it stands (HH-22)', async () => {
  const { as, notes } = await start()
  // Ravi cannot take Asha's shared note and hide it in one step, nor take it at all.
  await expect(as(ravi).update('note', 'n-asha-open', { owner_id: 'ravi', private: 1 })).rejects.toThrow(/Only its Owner, or a Guardian of its Owner/)
  await expect(as(ravi).update('note', 'n-asha-open', { owner_id: 'ravi' })).rejects.toThrow(Refused)
  await expect(as(ravi).update('note', 'n-asha-open', { owner_id: null })).rejects.toThrow(Refused)
  expect(await notes(asha)).toContain('n-asha-open')
  // He may still change what is neither.
  expect(await as(ravi).update('note', 'n-asha-open', { body: 'made-up edit', owner_id: 'asha', private: 0 })).toBe(true)
  // What the Almirah owns, any Full Member may take on; and an Owner may hand their own record over.
  expect(await as(ravi).update('note', 'n-almirah', { owner_id: 'ravi' })).toBe(true)
  expect(await as(asha).update('note', 'n-asha-open', { owner_id: 'ravi' })).toBe(true)
  // A Guardian speaks for their ward.
  expect(await as({ ...ravi, guardianOf: ['kiran'] }).update('note', 'n-kiran-private', { private: 0 })).toBe(true)
})

test('a parent the Viewer cannot see is refused exactly as a parent that does not exist', async () => {
  const { as } = await start()
  const refusal = async (write: Promise<unknown>) => {
    const error = await write.then(() => null, (e) => e)
    expect(error).toBeInstanceOf(Refused)
    return error instanceof Error ? error.message : String(error)
  }
  const hidden = await refusal(as(ravi).insert('note_line', { id: 'l7', note_id: 'n-asha-private', text: 'made-up' }))
  const missing = await refusal(as(ravi).insert('note_line', { id: 'l8', note_id: 'no-such-note', text: 'made-up' }))
  expect(hidden).toBe(missing)
  const movedToHidden = await refusal(as(ravi).update('note_line', 'l2', { note_id: 'n-asha-private' }))
  const movedToMissing = await refusal(as(ravi).update('note_line', 'l2', { note_id: 'no-such-note' }))
  expect(movedToHidden).toBe(missing)
  expect(movedToMissing).toBe(missing)
})

test('writes in one transaction happen together or not at all', async () => {
  const { as, notes } = await start()
  const both = as(asha).transaction(async (write) => {
    await write.insert('note', { id: 'n-both', owner_id: 'asha', private: 0, body: 'made-up' })
    await write.insert('note_line', { id: 'l-both', note_id: 'no-such-note', text: 'made-up' })
  })
  await expect(both).rejects.toThrow(Refused)
  expect(await notes(asha)).not.toContain('n-both')

  expect(
    await as(asha).transaction(async (write) => {
      await write.insert('note', { id: 'n-both', owner_id: 'asha', private: 1, body: 'made-up' })
      await write.insert('note_line', { id: 'l-both', note_id: 'n-both', text: 'made-up' })
      return write.update('note', 'n-both', { body: 'made-up edit' })
    }),
  ).toBe(true)
  expect(await notes(asha)).toContain('n-both')
  expect(await notes(ravi)).not.toContain('n-both')
})

test('a Viewer deletes only a record they can see; one they cannot see looks like it is not there', async () => {
  const { as, notes } = await start()
  expect(await as(ravi).delete('note_line', 'l1')).toBe(false)
  expect(await as(asha).delete('note_line', 'l1')).toBe(true)
  expect(await as(ravi).delete('note', 'n-asha-private')).toBe(false)
  expect(await as(asha).delete('note', 'n-asha-private')).toBe(true)
  expect(await notes(asha)).toEqual(['n-almirah', 'n-asha-open'])
  // A record others still point at is refused, as any write that would break a reference is.
  await expect(as(asha).delete('note', 'n-almirah')).rejects.toThrow(Refused)
})

test('a transaction reads through the same scoping, and sees its own writes, so a check and the write it guards happen together', async () => {
  const { as } = await start()
  const seen = await as(ravi).transaction(async (write) => {
    await write.insert('note', { id: 'n-ravi', owner_id: 'ravi', private: 1, body: 'made-up' })
    return (await write.selectFrom('note').select('id').orderBy('id').execute()).map((row) => row.id)
  })
  expect(seen).toEqual(['n-almirah', 'n-asha-open', 'n-ravi'])
})

test('the server reads a table for its own work only where the declaration names that use; nobody sees more through scoped (HH-23)', async () => {
  const { visibility, as } = await start()
  expect(await visibility.internal<Tables>().selectFrom('shared_thing').select('id').execute()).toEqual([{ id: 's1' }])
  // A Limited Member still sees none of it.
  expect(await as(kiran).selectFrom('shared_thing').selectAll().execute()).toEqual([])
  expect(() => visibility.internal<Tables>().selectFrom('note')).toThrow(/no internal use/)
  expect(() => visibility.internal<Tables>().selectFrom('diary')).toThrow(/no visibility declaration/)
})

