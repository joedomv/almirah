import type { MiddlewareHandler } from 'hono'

/**
 * The one check on who may change what the Almirah shares (HH-29).
 * shortcut: lets every caller through, because sign-in (#34) and roles (#38) do not exist yet.
 * They fill this in: 401 with no session, 403 for a Limited Member. The todo tests in
 * `core/secrets/routes.test.ts` name the behaviour owed.
 */
export const requireFullMember: MiddlewareHandler = async (_c, next) => {
  await next()
}
