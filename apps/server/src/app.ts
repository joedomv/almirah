import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { sql } from 'kysely'
import type { Db } from './core/db/open.ts'
import { secretsRoutes } from './core/secrets/routes.ts'
import type { Secrets } from './core/secrets/secrets.ts'

export interface AppOptions {
  db: Db
  secrets: Secrets
  /** The folder holding the web app's built files. Left out, only the API is served. */
  clientDir?: string
}

export function createApp({ db, secrets, clientDir }: AppOptions) {
  const app = new Hono()
    // OPS-34: no sign-in, and the body reveals nothing.
    .get('/healthz', async (c) => {
      try {
        await sql`select 1`.execute(db)
        return c.text('ok')
      } catch {
        return c.text('unavailable', 503)
      }
    })
    .get('/api/version', async (c) => {
      const row = await db.selectFrom('meta').select('value').where('key', '=', 'server_version').executeTakeFirstOrThrow()
      return c.json({ version: row.value })
    })
    .route('/api/secrets', secretsRoutes(secrets))

  if (clientDir) {
    app.use('*', serveStatic({ root: clientDir }))
    // The web app is a single page: unknown paths get its index.
    app.get('*', serveStatic({ root: clientDir, path: 'index.html' }))
  }
  return app
}

export type AppType = ReturnType<typeof createApp>
