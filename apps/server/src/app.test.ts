import { randomBytes } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createApp } from './app.ts'
import { openDatabase } from './core/db/open.ts'
import { createJobs } from './core/jobs/jobs.ts'
import { createSecrets } from './core/secrets/secrets.ts'

const tempDir = () => mkdtempSync(join(tmpdir(), 'almirah-'))

test('GET /healthz returns 200 when the database opens and the job runner is alive, 503 when it is not (OPS-34)', async () => {
  const db = await openDatabase({ dataDir: tempDir(), version: '1.2.3' })
  const jobs = createJobs({ db, now: Date.now, log: () => {} })
  const app = await createApp({ db, documentsDir: tempDir(), secrets: createSecrets({ db, masterKey: randomBytes(32) }), jobs })
  expect((await app.request('/healthz')).status).toBe(503)
  jobs.start()
  const res = await app.request('/healthz')
  expect(res.status).toBe(200)
  expect(await res.text()).toBe('ok')
  jobs.stop()
  expect((await app.request('/healthz')).status).toBe(503)
})

test('GET /healthz returns 503 when the database is closed (OPS-34)', async () => {
  const db = await openDatabase({ dataDir: tempDir(), version: '1.2.3' })
  const jobs = createJobs({ db, now: Date.now, log: () => {} })
  const app = await createApp({ db, documentsDir: tempDir(), secrets: createSecrets({ db, masterKey: randomBytes(32) }), jobs })
  jobs.start()
  await db.destroy()
  const res = await app.request('/healthz')
  jobs.stop()
  expect(res.status).toBe(503)
})

test('GET /api/version returns the version stored in the database', async () => {
  const db = await openDatabase({ dataDir: tempDir(), version: '1.2.3' })
  const res = await (await createApp({ db, documentsDir: tempDir(), secrets: createSecrets({ db, masterKey: randomBytes(32) }) })).request('/api/version')
  expect(await res.json()).toEqual({ version: '1.2.3', demo: false })
})

test('the server serves the built web app', async () => {
  const clientDir = tempDir()
  writeFileSync(join(clientDir, 'index.html'), '<title>Almirah</title>')
  const db = await openDatabase({ dataDir: tempDir(), version: '1.2.3' })
  const res = await (await createApp({ db, documentsDir: tempDir(), secrets: createSecrets({ db, masterKey: randomBytes(32) }), clientDir })).request('/')
  expect(await res.text()).toContain('Almirah')
})
