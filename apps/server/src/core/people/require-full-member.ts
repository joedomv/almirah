import type { MiddlewareHandler } from 'hono'
import type { Auth } from './auth.ts'

/**
 * The one check on who may change what the Almirah shares (HH-29): 401 with no session.
 * shortcut: every signed-in Member passes, because roles (#38) do not exist yet. #38 adds 403 for a
 * Limited Member; the todo test in `core/secrets/routes.test.ts` names the behaviour owed.
 */
export const requireFullMember =
  (auth: Auth): MiddlewareHandler =>
  async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    if (!session) return c.json({ error: 'Sign in first.' }, 401)
    await next()
  }
