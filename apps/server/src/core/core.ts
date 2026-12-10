import type { MiddlewareHandler } from 'hono'
import type { Db } from './db/open.ts'
import type { Auth } from './people/auth.ts'
import { declaresRole, FULL_MEMBERS_ONLY } from './people/roles.ts'
import { viewerOf } from './people/viewer.ts'
import { createCapturing, type Captures, type Capturing } from './sources/capturing.ts'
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
  /** Every declaration so far, for code that walks every table, such as leaving (HH-28). */
  declared(): Readonly<Record<string, Declaration>>
  /**
   * Middleware and a role declaration (HH-32): 401 with no session; otherwise sets `c.var.viewer` and `c.var.scoped`.
   * `DB` is the tables the routes use. With `'full'`, a Limited Member gets 403: for routes that change what the Almirah shares (HH-29).
   */
  signedIn<DB>(needs?: 'member' | 'full'): MiddlewareHandler<SignedIn<DB>>
  now(): number
  /** The Almirah's Home currency, which every total is shown in (TXN-30), whoever the Viewer is. */
  homeCurrency(): Promise<string>
  /** The Area's parsing rules, and the handler its Captures are routed to by kind (CAP-16, ADR 0009). */
  captures<F, DB>(area: Capturing<F, DB>): void
}

/** `db` only builds each request's Viewer (`viewerOf`) and reads the Home currency: nothing handed out leads to it. */
export function createCore({ db, auth, visibility, now, capturing = createCapturing() }: { db: Db; auth: Auth; visibility: Visibility; now: () => number; capturing?: Captures }): Core {
  return {
    captures: capturing.add,
    declare: visibility.declare,
    declared: visibility.declared,
    now,
    // Set once at setup and never secret: a Limited Member, who cannot read the Almirah's record, gets totals in it too.
    homeCurrency: async () => (await db.selectFrom('almirah').select('home_currency').executeTakeFirstOrThrow()).home_currency,
    signedIn: <DB>(needs: 'member' | 'full' = 'member'): MiddlewareHandler<SignedIn<DB>> =>
      declaresRole(async (c, next) => {
        const session = await auth.api.getSession({ headers: c.req.raw.headers })
        if (!session) return c.json({ error: 'Sign in first.' }, 401)
        if (needs === 'full' && session.user.role !== 'full') return c.json({ error: FULL_MEMBERS_ONLY }, 403)
        const viewer = await viewerOf(db, session.user)
        c.set('viewer', viewer)
        c.set('scoped', visibility.scoped<DB>(viewer))
        await next()
      }),
  }
}

export type { Capturing, NewCapture, Rule } from './sources/capturing.ts'
export { settled, type ReviewTables } from './review/review.ts'
