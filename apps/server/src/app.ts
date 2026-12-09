import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { sql } from 'kysely'
import type { Db } from './core/db/open.ts'
import { devicesRoutes } from './core/people/devices.ts'
import { resetRoutes } from './core/people/reset-link.ts'
import { createAuth } from './core/people/auth.ts'
import { invitesRoutes, peopleRoutes } from './core/people/invites.ts'
import { createSetup } from './setup/setup.ts'
import { secretsRoutes } from './core/secrets/routes.ts'
import type { Secrets } from './core/secrets/secrets.ts'

export interface AppOptions {
  db: Db
  secrets: Secrets
  /** The folder holding the web app's built files. Left out, only the API is served. */
  clientDir?: string
  /** Where the setup code is printed (HH-2). */
  log?: (line: string) => void
  now?: () => number
}

export async function createApp({ db, secrets, clientDir, log = console.log, now = Date.now }: AppOptions) {
  const auth = await createAuth(db, secrets, now)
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
    .route('/', await createSetup({ db, auth, secrets, log, now }))
    .on(['GET', 'POST'], '/api/auth/*', (c) => auth.handler(c.req.raw))
    // Who is signed in on this device, and the Almirah they belong to.
    .get('/api/me', async (c) => {
      const session = await auth.api.getSession({ headers: c.req.raw.headers })
      if (!session) return c.json({ error: 'Sign in first.' }, 401)
      const almirah = await db.selectFrom('almirah').select(['name', 'home_currency']).executeTakeFirstOrThrow()
      const { name, email, role, twoFactorEnabled } = session.user
      return c.json({ member: { name, email, role, totp: twoFactorEnabled === true }, almirah: { name: almirah.name, homeCurrency: almirah.home_currency } }, 200)
    })
    .route('/', resetRoutes({ db, auth, now }))
    .route('/api/devices', devicesRoutes(db, auth))
    .route('/api/secrets', secretsRoutes(secrets, auth))
    .route('/api/invites', invitesRoutes({ db, auth, now }))
    .route('/api/people', peopleRoutes({ db, auth }))

  if (clientDir) {
    app.use('*', serveStatic({ root: clientDir }))
    // The web app is a single page: unknown paths get its index.
    app.get('*', serveStatic({ root: clientDir, path: 'index.html' }))
  }
  return app
}

export type AppType = Awaited<ReturnType<typeof createApp>>
