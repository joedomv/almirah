import { serve } from '@hono/node-server'
import pkg from '../package.json' with { type: 'json' }
import { createApp, migrations } from './app.ts'
import { openDatabase } from './core/db/open.ts'
import { loadMasterKey } from './core/secrets/master-key.ts'
import { createSecrets } from './core/secrets/secrets.ts'

// The composition root: the one place that will list the Areas (ADR 0009).
try {
  const dataDir = process.env.DATA_DIR ?? 'data'
  // Before the database opens: only then does a missing database still mean a first start (OPS-13).
  const masterKey = loadMasterKey({ keysDir: process.env.KEYS_DIR ?? 'keys', dataDir })
  const db = await openDatabase({ dataDir, version: pkg.version, migrations })
  const secrets = createSecrets({ db, masterKey })
  const port = Number(process.env.PORT ?? 8080)
  // An empty SETUP_PASSWORD, as compose passes when .env has none, means none (HH-2).
  const app = await createApp({ db, secrets, clientDir: process.env.CLIENT_DIR, publicUrl: process.env.PUBLIC_URL || undefined, setupPassword: process.env.SETUP_PASSWORD || undefined })
  serve({ fetch: app.fetch, port })
  console.log(`Almirah ${pkg.version} is listening on port ${port}`)
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
