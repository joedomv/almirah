import { serve, type ServerType } from '@hono/node-server'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { holdDataLock } from './core/db/lock.ts'
import pkg from '../package.json' with { type: 'json' }
import { createApp, migrations } from './app.ts'
import { openDatabase, type Db } from './core/db/open.ts'
import { createBackups, type Backups } from './core/backups/backups.ts'
import { createJobs, type Jobs } from './core/jobs/jobs.ts'
import { loadMasterKey } from './core/secrets/master-key.ts'
import { createSecrets } from './core/secrets/secrets.ts'
import { createModels } from './core/ai/models.ts'
import { evalModel } from './eval/model-eval.ts'
import { releaseFrom } from './core/status/status.ts'
import { outbound } from './core/outbound.ts'

/** How long a stopping server waits for its work: under compose's `stop_grace_period` (30 s), after which Docker kills it. */
const STOP_WAIT_MS = Number(process.env.STOP_WAIT_MS ?? 25_000)

// What is running, filled in as it starts, so a stop at any point closes what there is.
const running: { server?: ServerType; jobs?: Jobs; backups?: Backups; db?: Db; lock?: { release(): void } } = {}
let stopping: Promise<void> | undefined
/**
 * The one way the server stops, on SIGTERM (`docker stop`) or SIGINT, however often they come (#64 review finding 6):
 * it takes no new request and claims no new job, waits up to STOP_WAIT_MS for the requests, the job and the backups in
 * hand, puts back a job still running with its try not counted, closes SQLite, and only then gives up the data folder's
 * lock, so the next start or a restore need not wait for it to go stale.
 */
const shutdown = () =>
  (stopping ??= (async () => {
    const { server, jobs, backups, db, lock } = running
    try {
      console.log(`Stopping: finishing the work in hand, for up to ${STOP_WAIT_MS / 1000} s.`)
      const deadline = new Promise<void>((resolve) => setTimeout(resolve, STOP_WAIT_MS))
      const answered = new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
      if (server && 'closeIdleConnections' in server) server.closeIdleConnections()
      await Promise.all([jobs?.shutdown(deadline), Promise.race([Promise.all([answered, backups?.idle()]), deadline])])
      await db?.destroy()
    } catch (e) {
      console.error(`Stopping: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      lock?.release()
      process.exit(0)
    }
  })())
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    shutdown().catch(() => process.exit(1))
  })
}

// The composition root: the one place that will list the Areas (ADR 0009).
try {
  const dataDir = process.env.DATA_DIR ?? 'data'
  // Before the database opens: only then does a missing database still mean a first start (OPS-13).
  const keysDir = process.env.KEYS_DIR ?? 'keys'
  // Held while the server runs, so `almirah restore` never works on the same folder (OPS-25).
  mkdirSync(dataDir, { recursive: true })
  running.lock = holdDataLock(dataDir, 'server')
  const masterKey = loadMasterKey({ keysDir, dataDir })
  const db = (running.db = await openDatabase({ dataDir, version: pkg.version, migrations }))
  const secrets = createSecrets({ db, masterKey })
  const port = Number(process.env.PORT ?? 8080)
  // An empty SETUP_PASSWORD, as compose passes when .env has none, means none (HH-2).
  const jobs = (running.jobs = createJobs({ db, now: Date.now, log: console.log }))
  // OLLAMA_URL: a local model's OpenAI-compatible address, such as http://host.docker.internal:11434/v1 (ASK-20).
  const timeZone = process.env.TZ || undefined
  const models = createModels({ db, secrets, ollamaUrl: process.env.OLLAMA_URL || undefined, timeZone })
  // rclone is in the image (ADR 0001); RCLONE names another binary.
  const backups = (running.backups = createBackups({ db, secrets, dataDir, keysDir, masterKey, rclone: process.env.RCLONE || 'rclone', timeZone, now: Date.now, log: console.log }))
  // MARKET_DATA=off: the daily market data requests (HLD-11) are never made; the README lists every host they go to.
  const market = process.env.MARKET_DATA === 'off' ? null : outbound(fetch)
  const app = await createApp({ db, secrets, documentsDir: join(dataDir, 'documents'), jobs, models, evaluate: evalModel, backups, outbound: market, release: releaseFrom(process.env.RELEASE_CHECK, { db, fetch, now: Date.now }), clientDir: process.env.CLIENT_DIR, publicUrl: process.env.PUBLIC_URL || undefined, trustedProxy: process.env.TRUSTED_PROXY || undefined, setupPassword: process.env.SETUP_PASSWORD || undefined, timeZone })
  running.server = serve({ fetch: app.fetch, port })
  jobs.start()
  console.log(`Almirah ${pkg.version} is listening on port ${port}`)
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  running.lock?.release()
  process.exit(1)
}
