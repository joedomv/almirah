import { serve } from '@hono/node-server'
import pkg from '../package.json' with { type: 'json' }
import { createApp } from './app.ts'
import { openDatabase } from './core/db/open.ts'

// The composition root: the one place that will list the Areas (ADR 0009).
try {
  const db = await openDatabase({ dataDir: process.env.DATA_DIR ?? 'data', version: pkg.version })
  const port = Number(process.env.PORT ?? 8080)
  const app = await createApp({ db, clientDir: process.env.CLIENT_DIR })
  serve({ fetch: app.fetch, port })
  console.log(`Almirah ${pkg.version} is listening on port ${port}`)
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
