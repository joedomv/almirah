import type { MiddlewareHandler } from 'hono'
import { matchedRoutes } from 'hono/route'
import type { Auth } from './auth.ts'

// HH-32: every endpoint declares the role it needs, as the first middleware it runs. These are the declarations.
const declarations = new WeakSet<object>()

/** Marks `middleware` as a role declaration: the check an endpoint runs first, before anything else of its own. */
export const declaresRole = <M extends MiddlewareHandler<any>>(middleware: M): M => {
  declarations.add(middleware)
  return middleware
}

/** Anyone at all, signed in or not: first run, sign-in itself, an invite being accepted, the web app's files. */
export const anyone: MiddlewareHandler = declaresRole(async (_c, next) => {
  await next()
})

export const FULL_MEMBERS_ONLY = 'Only a Full Member can change what the Almirah shares.'

/** Any signed-in Member, Full or Limited, for their own things (HH-30): 401 with no session. */
export const requireMember = (auth: Auth): MiddlewareHandler =>
  declaresRole(async (c, next) => {
    if (!(await auth.api.getSession({ headers: c.req.raw.headers }))) return c.json({ error: 'Sign in first.' }, 401)
    await next()
  })

/** The one check on who may change what the Almirah shares (HH-29, HH-30): 401 with no session, 403 for a Limited Member. */
export const requireFullMember = (auth: Auth): MiddlewareHandler =>
  declaresRole(async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    if (!session) return c.json({ error: 'Sign in first.' }, 401)
    if (session.user.role !== 'full') return c.json({ error: FULL_MEMBERS_ONLY }, 403)
    await next()
  })

/**
 * Mounted first on the whole app (HH-32): refuses a request when the first thing its route would run is not a role
 * declaration, so an endpoint added without one refuses every request. A path no route answers stays a 404.
 */
export const rolesDeclared: MiddlewareHandler = async (c, next) => {
  const first = matchedRoutes(c).find((route) => route.handler !== rolesDeclared)
  if (first && !declarations.has(first.handler)) return c.json({ error: 'This endpoint declares no role, so it refuses every request (HH-32).' }, 403)
  await next()
}
