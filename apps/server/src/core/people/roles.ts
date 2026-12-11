import type { MiddlewareHandler } from 'hono'
import { matchedRoutes } from 'hono/route'
import type { Auth } from './auth.ts'

// HH-32: every endpoint declares the role it needs, as the first middleware it runs. These are the declarations.
const declarations = new WeakSet<object>()
const passThrough = new WeakSet<object>()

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

/** Marks `middleware` as running before every endpoint and deciding nobody's access, such as `proxyHeaders`: the role check looks past it. */
export const beforeEveryEndpoint = <M extends MiddlewareHandler<any>>(middleware: M): M => {
  passThrough.add(middleware)
  return middleware
}

/**
 * Mounted first on the whole app (HH-32): refuses a request when the first thing its route would run is not a role
 * declaration, so an endpoint added without one refuses every request. A path no route answers stays a 404.
 */
export const rolesDeclared: MiddlewareHandler = async (c, next) => {
  const first = matchedRoutes(c).find((route) => route.handler !== rolesDeclared && !passThrough.has(route.handler))
  if (first && !declarations.has(first.handler)) return c.json({ error: 'This endpoint declares no role, so it refuses every request (HH-32).' }, 403)
  await next()
}

/**
 * The web app's files and its single-page fallback, for anyone. Never an `/api` path: an API route that matched no
 * endpoint of its own gets a 404 here, so the fallback can never authorize one (HH-32).
 */
export const webApp: MiddlewareHandler = declaresRole(async (c, next) => {
  if (c.req.path === '/api' || c.req.path.startsWith('/api/')) return c.notFound()
  await next()
})

/**
 * The sign-in library's endpoints the app uses, under `/api/auth`, and who may call each (HH-32). Every other one it
 * has is refused with 404: account deletion, renaming, social sign-in, email flows, and session lists the app does itself.
 */
export const signInEndpoints: Record<string, 'anyone' | 'member'> = {
  '/get-session': 'anyone',
  '/sign-in/email': 'anyone',
  '/sign-out': 'anyone',
  // The second step of sign-in: the two-factor cookie, not a session, says who is signing in (HH-8).
  '/two-factor/verify-totp': 'anyone',
  '/two-factor/verify-backup-code': 'anyone',
  '/passkey/generate-authenticate-options': 'anyone',
  '/passkey/verify-authentication': 'anyone',
  '/change-password': 'member',
  '/two-factor/enable': 'member',
  '/two-factor/disable': 'member',
  '/two-factor/generate-backup-codes': 'member',
  '/passkey/generate-register-options': 'member',
  '/passkey/verify-registration': 'member',
  '/passkey/list-user-passkeys': 'member',
  '/passkey/delete-passkey': 'member',
}

/** The role declaration of `/api/auth/*`: each endpoint as `signInEndpoints` says, and nothing else. */
export const signInGate = (auth: Auth): MiddlewareHandler =>
  declaresRole(async (c, next) => {
    const access = signInEndpoints[c.req.path.slice('/api/auth'.length)]
    if (!access) return c.json({ error: 'Not found.' }, 404)
    if (access === 'member' && !(await auth.api.getSession({ headers: c.req.raw.headers }))) return c.json({ error: 'Sign in first.' }, 401)
    await next()
  })
