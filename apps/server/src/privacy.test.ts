import { sql } from 'kysely'
import { expect, test } from 'vitest'
import { newId } from './core/db/id.ts'
import type { Declaration, Viewer } from './core/visibility/visibility.ts'
import { startSignedIn } from './test-support.ts'

// The privacy suite (HH-25, acceptance 5). It finds every declared table and every endpoint by itself:
// a table or route added later is covered with no new test. A new table only has to carry an `example` in its declaration.
//
// The story: Asha owns one Private record in every table that can hold one. Ravi, another Full Member, must get
// exactly what he got before those records existed, from the data layer and from every endpoint.

const s = await startSignedIn(() => Date.parse('2026-03-04T10:00:00Z'))
const asRavi = await s.join()
const declared = s.visibility.declared()
const db = s.db as any

const personOf = async (email: string): Promise<string> => (await db.selectFrom('member').select('personId').where('email', '=', email).executeTakeFirstOrThrow()).personId
const asha: Viewer = { personId: await personOf('asha@example.test'), role: 'full', guardianOf: [] }
const ravi: Viewer = { personId: await personOf('ravi@example.test'), role: 'full', guardianOf: [] }

/** The declaration that holds the Owner and Private columns a table's visibility comes from. */
const rootOf = (table: string): Extract<Declaration, { owner: unknown }> => {
  const declaration = declared[table]!
  return 'inherits' in declaration ? rootOf(declaration.inherits) : declaration
}
// The tables a Private record can live in: those whose root has an Owner and a Private column.
const privateTables = Object.keys(declared).filter((table) => rootOf(table).owner && rootOf(table).private)
// Decided up front, so requests made before the records exist can already ask for them by id.
const ids = Object.fromEntries(privateTables.map((table) => [table, newId()]))

/** Asha's Private record in `table`, as a row to insert. */
function privateRow(table: string): Record<string, unknown> {
  const declaration = declared[table]!
  if (!declaration.example) throw new Error(`Give table "${table}" an \`example\` in its visibility declaration, so the privacy suite can test it.`)
  if ('inherits' in declaration) return { ...declaration.example, id: ids[table], [declaration.via]: ids[declaration.inherits] }
  return { ...declaration.example, id: ids[table], [declaration.owner!]: asha.personId, [declaration.private!]: 1 }
}
async function addAshasPrivateRecords() {
  const done = new Set<string>()
  const add = async (table: string) => {
    if (done.has(table)) return
    done.add(table)
    const declaration = declared[table]!
    if ('inherits' in declaration) await add(declaration.inherits)
    await db.insertInto(table).values(privateRow(table)).execute()
  }
  for (const table of privateTables) await add(table)
}

// Every endpoint the app has. A path parameter is filled with each Private record's id in turn.
// Requests that change things are sent only at a record's id, with an empty body: they must find nothing there.
const requests = [...new Set(
  s.app.routes.flatMap((route) => {
    const method = route.method === 'ALL' ? 'GET' : route.method
    const path = route.path.replace('*', '')
    if (!path.includes(':')) return method === 'GET' ? [`GET ${path}`] : []
    return Object.values(ids).map((id) => `${method} ${path.replace(/:\w+/g, id)}`)
  }),
)]

/** "As visible to you" is the one thing a response may say about hidden records (APP-10, HLD-21), so it is left out of the comparison. */
const withoutTheLabel = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(withoutTheLabel)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'asVisibleToYou').map(([key, v]) => [key, withoutTheLabel(v)]))
      : value

async function answers(as: (init?: RequestInit) => RequestInit) {
  const out: Record<string, { status: number; body: unknown; raw: string }> = {}
  for (const request of requests) {
    const [method, path] = request.split(' ') as [string, string]
    const res = await s.app.request(path, as(method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: '{}' }))
    const raw = await res.text()
    let body: unknown = raw
    try {
      body = withoutTheLabel(JSON.parse(raw))
    } catch {}
    out[request] = { status: res.status, body, raw }
  }
  return out
}
const rowsSeen = async (viewer: Viewer) =>
  Object.fromEntries(await Promise.all(Object.keys(declared).map(async (table) => [table, await s.visibility.scoped<any>(viewer).selectFrom(table).selectAll().execute()])))

// Before, then after.
const before = { rows: await rowsSeen(ravi), answers: await answers(asRavi), ashas: await answers(s.signedIn) }
await addAshasPrivateRecords()
const after = { rows: await rowsSeen(ravi), answers: await answers(asRavi), ashas: await answers(s.signedIn) }

test('the suite found the tables and endpoints it is meant to guard', () => {
  expect(privateTables).toEqual(expect.arrayContaining(['account', 'balance_snapshot']))
  expect(requests).toEqual(expect.arrayContaining(['GET /api/people', 'GET /api/finance/accounts', 'GET /api/finance/net-worth', `PATCH /api/finance/accounts/${ids.account}`]))
  // Ravi is signed in, so the comparison below is not between two refusals.
  expect(after.answers['GET /api/me']!.status).toBe(200)
})

test.each(Object.keys(declared))('declared table %s can be read through scoped(viewer), so its declaration names real columns', async (table) => {
  expect(Array.isArray(after.rows[table])).toBe(true)
})

test.each(privateTables)("%s: Ravi never receives Asha's Private record, by any query (HH-25)", async (table) => {
  const id = ids[table]!
  const forRavi = s.visibility.scoped<any>(ravi)
  // Asha has it, so the record is really there to be hidden.
  expect(await s.visibility.scoped<any>(asha).selectFrom(table).select('id').where('id', '=', id).execute()).toHaveLength(1)
  // Ravi's whole view of the table is what it was before the record existed: rows, and so counts and totals.
  expect(after.rows[table]).toEqual(before.rows[table])
  expect(await forRavi.selectFrom(table).select('id').where('id', '=', id).execute()).toEqual([])
  const counted: any = await forRavi.selectFrom(table).select((eb: any) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()
  expect(counted.n).toBe(before.rows[table].length)
  // Joined from any other declared table, it is still not there.
  for (const other of Object.keys(declared)) {
    const joined = await forRavi.selectFrom(`${other} as o`).innerJoin(`${table} as t`, (join: any) => join.onTrue()).select('t.id').where('t.id', '=', id).execute()
    expect(joined, `joined from ${other}`).toEqual([])
  }
  // He cannot change it, and is only told that something is hidden.
  expect(await forRavi.update(table, id, {})).toBe(false)
  expect(await forRavi.hidesAny(table)).toBe(true)
})

test('a table with no declaration cannot be read through scoped(viewer): every such table in the database is refused (HH-24)', async () => {
  const { rows } = await sql<{ name: string }>`select name from sqlite_master where type = 'table'`.execute(s.db)
  const undeclared = rows.map((row) => row.name).filter((name) => !(name in declared))
  expect(undeclared).toEqual(expect.arrayContaining(['secret', 'session', 'credential']))
  for (const table of undeclared) {
    await expect(s.visibility.scoped<any>(asha).selectFrom(table).selectAll().execute(), table).rejects.toThrow(/no visibility declaration/)
  }
})

test.each(requests)("%s answers Ravi the same whether or not Asha's Private records exist (HH-25, acceptance 5)", (request) => {
  const { raw, ...answer } = after.answers[request]!
  const { raw: _raw, ...was } = before.answers[request]!
  expect(answer).toEqual(was)
  for (const [table, id] of Object.entries(ids)) expect(raw, `the id of Asha's Private ${table}`).not.toContain(id)
})

test("the records are real: Asha's own answers and totals changed when they were added", () => {
  const list = after.ashas['GET /api/finance/accounts']!
  expect(list.raw).toContain(ids.account)
  expect(before.ashas['GET /api/finance/accounts']!.raw).not.toContain(ids.account)
  expect(after.ashas['GET /api/finance/net-worth']!.body).toEqual({ totals: [{ currency: 'INR', amountMinor: 987_654 }] })
  // And Ravi's total is as it was, labelled.
  expect(after.answers['GET /api/finance/net-worth']!.body).toEqual({ totals: [] })
  expect(JSON.parse(after.answers['GET /api/finance/net-worth']!.raw).asVisibleToYou).toBe(true)
})
