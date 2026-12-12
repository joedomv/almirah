import { Hono } from 'hono'
import { Kysely } from 'kysely'
import { expect, test } from 'vitest'
import { createCore, type SignedIn } from './core.ts'
import { createAuth } from './people/auth.ts'
import { startSignedIn } from '../test-support.ts'
import { createModelJobs } from './ai/model-job.ts'
import { createJobs } from './jobs/jobs.ts'
import { ALMIRAH } from './secrets/secrets.ts'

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

test('an Almirah job reads and writes only the tables it named, has no Viewer and no way to follow links, asks the internet only through what it is given, and reads only an operator\'s key (HLD-11, ADR 0004)', async () => {
  const s = await startSignedIn()
  // An open Account of Asha's: the Almirah's job named no Account table, so it must not reach it, nor any Person.
  await s.app.request('/api/finance/accounts', s.signedIn({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Made-up savings', kind: 'savings', institution: 'Example Bank', currency: 'INR', ownerId: null, balanceMinor: 1_00 }) }))
  await s.secrets.set('tiingo-api-key', ALMIRAH, 'made-up-key')
  await s.secrets.set('google-client-secret', ALMIRAH, 'made-up-secret')
  const asked: string[] = []
  const jobs = createJobs({ db: s.db, now: Date.now, log: () => undefined })
  const modelJobs = createModelJobs({ db: s.db, visibility: s.visibility, models: s.models, jobs, log: () => undefined, now: Date.now, secrets: s.secrets, outbound: async (url) => (asked.push(url), { status: 200, body: Buffer.from('made-up') }) })
  const core = createCore({ db: s.db, auth: await createAuth(s.db, s.secrets), visibility: s.visibility, now: Date.now, modelJobs })
  const seen: Record<string, unknown> = {}
  const held: unknown[] = []
  const refused = (work: () => Promise<unknown>) => work().then(
    () => 'reached',
    () => 'refused',
  )
  type Tables = { category: { id: string; name: string }; account: { id: string; name: string } }
  core.almirahJob<Tables>('made-up-almirah-job', 60_000, ['category'], async (run) => {
    held.push(run)
    seen.categories = (await run.tables.selectFrom('category').select('id').execute()).length
    seen.account = await refused(() => run.tables.selectFrom('account').select('id').execute())
    seen.join = await refused(() => run.tables.selectFrom('category').innerJoin('account', 'account.id', 'category.id').select('category.id').execute())
    seen.subquery = await refused(() => run.tables.selectFrom('category').select('id').where('id', 'in', run.tables.selectFrom('account').select('id')).execute())
    seen.insert = await refused(() => run.tables.insert('account', { id: 'made-up', name: 'Made-up' }))
    seen.update = await refused(() => run.tables.update('account', 'made-up', { name: 'Made-up' }))
    seen.handle = Object.keys(run.tables).sort()
    seen.run = Object.keys(run).sort()
    seen.reply = (await run.get!('https://example.test/file')).body.toString()
    seen.key = await run.operatorKey('tiingo-api-key')
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a name that is no operator key, as code might pass by mistake
    seen.other = await refused(() => run.operatorKey('google-client-secret' as 'tiingo-api-key'))
  })
  await modelJobs.schedule()
  await jobs.tick()
  expect(seen).toEqual({
    categories: expect.any(Number),
    account: 'refused',
    join: 'refused',
    subquery: 'refused',
    insert: 'refused',
    update: 'refused',
    handle: ['delete', 'insert', 'selectFrom', 'update'],
    run: ['get', 'operatorKey', 'tables'],
    reply: 'made-up',
    key: 'made-up-key',
    other: 'refused',
  })
  expect(seen.categories).toBeGreaterThan(0)
  expect(asked).toEqual(['https://example.test/file'])
  expect(held.flatMap(reachable)).not.toContain(s.db)
  expect(held.flatMap(reachable).filter((value) => value instanceof Kysely)).toEqual([])
})
