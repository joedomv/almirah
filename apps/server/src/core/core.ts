import type { MiddlewareHandler } from 'hono'
import type { Auth } from './people/auth.ts'
import { declaresRole } from './people/roles.ts'
import { viewerOf } from './people/viewer.ts'
import type { Declaration, Scoped, Viewer, Visibility } from './visibility/visibility.ts'

/** What a route behind `core.signedIn()` finds on `c.var`. */
export interface SignedIn<DB> {
  Variables: { viewer: Viewer; scoped: Scoped<DB> }
}

/**
 * What an Area's `register(core)` is given (ADR 0009). The database is not in it, on purpose (HH-23):
 * an Area reads and writes only through `c.var.scoped`.
 */
export interface Core {
  /** Declares how the Area's tables are seen (HH-24). An undeclared table cannot be used at all. */
  declare(tables: Record<string, Declaration>): void
  /** Middleware: 401 with no session; otherwise sets `c.var.viewer` and `c.var.scoped`. `DB` is the tables the routes use. */
  signedIn<DB>(): MiddlewareHandler<SignedIn<DB>>
  now(): number
}

export function createCore({ auth, visibility, now }: { auth: Auth; visibility: Visibility; now: () => number }): Core {
  return {
    declare: visibility.declare,
    now,
    signedIn: <DB>(): MiddlewareHandler<SignedIn<DB>> =>
      // A role declaration (HH-32): any signed-in Member. What each may see and change is then the visibility rule's.
      declaresRole(async (c, next) => {
        const session = await auth.api.getSession({ headers: c.req.raw.headers })
        if (!session) return c.json({ error: 'Sign in first.' }, 401)
        const viewer = await viewerOf(session.user)
        c.set('viewer', viewer)
        c.set('scoped', visibility.scoped<DB>(viewer))
        await next()
      }),
  }
}
