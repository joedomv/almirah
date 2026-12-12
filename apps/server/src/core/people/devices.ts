import { Hono } from 'hono'
import type { Db } from '../db/open.ts'
import type { Auth } from './auth.ts'
import { requireMember } from './roles.ts'

/** A name a Member can recognise their device by, read from what the device said it was. */
export function deviceName(userAgent: string | null | undefined): string {
  const agent = userAgent ?? ''
  // The iOS app's requests carry CFNetwork, not a browser name.
  if (/CFNetwork|Expo|okhttp/.test(agent)) return 'Almirah app'
  const system = /iPhone|iPad|Android|Macintosh|Windows|Linux/.exec(agent)?.[0].replace('Macintosh', 'Mac')
  const browser = /Firefox|Edg|Chrome|Safari/.exec(agent)?.[0].replace('Edg', 'Edge')
  if (system && browser) return `${browser} on ${system}`
  return system ?? browser ?? 'Unknown device'
}

/** HH-10: a Member's devices are their sessions. Revoking one deletes it, so its next request has no session. */
export function devicesRoutes(db: Db, auth: Auth) {
  return new Hono()
    .use(requireMember(auth))
    .get('/', async (c) => {
      const signedIn = await auth.api.getSession({ headers: c.req.raw.headers })
      if (!signedIn) return c.json({ error: 'Sign in first.' }, 401)
      // Sign-in tables have no visibility declaration (HH-23), so this is filtered by Member here: a device is its Member's alone.
      const rows = await db
        .selectFrom('session')
        .select(['id', 'userAgent', 'createdAt', 'updatedAt'])
        .where('userId', '=', signedIn.user.id)
        .where('expiresAt', '>', new Date().toISOString())
        .orderBy('updatedAt', 'desc')
        .execute()
      const devices = rows.map((row) => ({
        id: row.id,
        name: deviceName(row.userAgent),
        signedInAt: row.createdAt,
        lastSeenAt: row.updatedAt,
        current: row.id === signedIn.session.id,
      }))
      return c.json({ devices }, 200)
    })
    .delete('/:id', async (c) => {
      const signedIn = await auth.api.getSession({ headers: c.req.raw.headers })
      if (!signedIn) return c.json({ error: 'Sign in first.' }, 401)
      const gone = await db.deleteFrom('session').where('id', '=', c.req.param('id')).where('userId', '=', signedIn.user.id).executeTakeFirst()
      if (gone.numDeletedRows === 0n) return c.json({ error: 'That is not one of your devices.' }, 404)
      return c.body(null, 204)
    })
}
