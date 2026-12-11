import { serve } from '@hono/node-server'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { holdDataLock } from './core/db/lock.ts'
import pkg from '../package.json' with { type: 'json' }
import { createApp, migrations } from './app.ts'
import { openDatabase } from './core/db/open.ts'
import { createBackups } from './core/backups/backups.ts'
import { createJobs } from './core/jobs/jobs.ts'
import { loadMasterKey } from './core/secrets/master-key.ts'
import { createSecrets } from './core/secrets/secrets.ts'
import { createModels } from './core/ai/models.ts'
import { releaseFrom } from './core/status/status.ts'

// The composition root: the one place that will list the Areas (ADR 0009).
try {
  const dataDir = process.env.DATA_DIR ?? 'data'
  // Before the database opens: only then does a missing database still mean a first start (OPS-13).
  const keysDir = process.env.KEYS_DIR ?? 'keys'
  // Held while the server runs, so `almirah restore` never works on the same folder (OPS-25).
  mkdirSync(dataDir, { recursive: true })
  const lock = holdDataLock(dataDir, 'server')
  // `docker stop` sends SIGTERM, which Node ignores as a container's first process: without this the server is killed
  // 10 s later, and its lock keeps the next start (an upgrade, a restart) or a restore out for 30 s more. SQLite's
  // journal keeps every finished write; an unfinished one is rolled back.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      lock.release()
      process.exit(0)
    })
  }
  const masterKey = loadMasterKey({ keysDir, dataDir })
  const db = await openDatabase({ dataDir, version: pkg.version, migrations })
  const secrets = createSecrets({ db, masterKey })
  const port = Number(process.env.PORT ?? 8080)
  // An empty SETUP_PASSWORD, as compose passes when .env has none, means none (HH-2).
  const jobs = createJobs({ db, now: Date.now, log: console.log })
  // OLLAMA_URL: a local model's OpenAI-compatible address, such as http://host.docker.internal:11434/v1 (ASK-20).
  const models = createModels({ db, secrets, ollamaUrl: process.env.OLLAMA_URL || undefined })
  const timeZone = process.env.TZ || undefined
  // rclone is in the image (ADR 0001); RCLONE names another binary.
  const backups = createBackups({ db, secrets, dataDir, keysDir, masterKey, rclone: process.env.RCLONE || 'rclone', timeZone, now: Date.now, log: console.log })
  const app = await createApp({ db, secrets, documentsDir: join(dataDir, 'documents'), jobs, models, backups, release: releaseFrom(process.env.RELEASE_CHECK, { db, fetch, now: Date.now }), clientDir: process.env.CLIENT_DIR, publicUrl: process.env.PUBLIC_URL || undefined, trustedProxy: process.env.TRUSTED_PROXY || undefined, setupPassword: process.env.SETUP_PASSWORD || undefined, timeZone })
  serve({ fetch: app.fetch, port })
  jobs.start()
  console.log(`Almirah ${pkg.version} is listening on port ${port}`)
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
