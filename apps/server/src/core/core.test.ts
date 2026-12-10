import { Hono } from 'hono'
import { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { createCore, type SignedIn } from './core.ts'
import { createAuth } from './people/auth.ts'
import { startSignedIn } from '../test-support.ts'

/** Everything reachable from `root` through properties, the way code holding `root` could reach it. */
function reachable(root: unknown): unknown[] {
  const seen = new Set<unknown>()
  const walk = (value: unknown) => {
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null || seen.has(value)) return
    seen.add(value)
    for (const key of Reflect.ownKeys(value)) {
      try {
        walk(Reflect.get(value, key))
      } catch {}
    }
    walk(Object.getPrototypeOf(value))
  }
  walk(root)
  return [...seen]
}

test('neither the core an Area is given, nor what a route finds on its request, leads to the database (HH-23)', async () => {
  const s = await startSignedIn()
  const core = createCore({ db: s.db, auth: await createAuth(s.db, s.secrets), visibility: s.visibility, now: Date.now })
  const held: unknown[] = [core]
  const app = new Hono<SignedIn<unknown>>().get('/', core.signedIn(), (c) => {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- SignedIn<unknown> names no tables; any one will do to build a query
    held.push(c.var.viewer, c.var.scoped, c.var.scoped.selectFrom('person' as never))
    return c.text('ok')
  })
  expect((await app.request('/', s.signedIn())).status).toBe(200)
  expect(held).toHaveLength(4)

  const found = held.flatMap(reachable)
  // The walk works: it finds the database when the database is there to find.
  expect(reachable({ hidden: { db: s.db } })).toContain(s.db)
  expect(found).not.toContain(s.db)
  expect(found.filter((value) => value instanceof Kysely)).toEqual([])
})

test('core.signedIn() answers 401 with no session', async () => {
  const s = await startSignedIn()
  const core = createCore({ db: s.db, auth: await createAuth(s.db, s.secrets), visibility: s.visibility, now: Date.now })
  const app = new Hono<SignedIn<unknown>>().get('/', core.signedIn(), (c) => c.text('ok'))
  expect((await app.request('/')).status).toBe(401)
})
