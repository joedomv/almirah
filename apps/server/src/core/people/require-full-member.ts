import type { MiddlewareHandler } from 'hono'
import type { Auth } from './auth.ts'

export const FULL_MEMBERS_ONLY = 'Only a Full Member can change what the Almirah shares.'

/** The one check on who may change what the Almirah shares (HH-29, HH-30): 401 with no session, 403 for a Limited Member. */
export const requireFullMember =
  (auth: Auth): MiddlewareHandler =>
  async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    if (!session) return c.json({ error: 'Sign in first.' }, 401)
    if (session.user.role !== 'full') return c.json({ error: FULL_MEMBERS_ONLY }, 403)
    await next()
  }
