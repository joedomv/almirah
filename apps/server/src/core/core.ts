import type { MiddlewareHandler } from 'hono'
import type { AlmirahRun, ModelJobs, ModelRun } from './ai/model-job.ts'
import type { AskRegistry, Asking } from './ask/ask.ts'
import type { Job } from './ai/models.ts'
import type { Db } from './db/open.ts'
import type { DocumentFile, Documents, DocumentTables } from './documents/documents.ts'
import type { Step } from './onboarding/onboarding.ts'
import type { Auth } from './people/auth.ts'
import { declaresRole, FULL_MEMBERS_ONLY } from './people/roles.ts'
import { viewerOf } from './people/viewer.ts'
import { createCapturing, type Captures, type Capturing } from './sources/capturing.ts'
import type { AggregatorHolding, CrossChecks } from './sources/indmoney.ts'
import type { Declaration, Scoped, Viewer, Visibility, Writer } from './visibility/visibility.ts'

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
  /** Today in the Almirah's time zone (`TZ` in `.env`, OPS-6), as `YYYY-MM-DD`: periods such as "this month" start from it. */
  today(): string
  /** The instant a day's `hour` o'clock begins in the Almirah's time zone, as milliseconds: such as a reminder's morning (CAT-27). */
  at(day: string, hour: number): number
  /** The Area's parsing rules, and the handler its Captures are routed to by kind (CAP-16, ADR 0009). */
  captures<F, DB>(area: Capturing<F, DB>): void
  /**
   * A Document's file, its state, and for an open PDF its text (CAP-31, #48, #56). `read` must be a reader the visibility
   * layer issued (`c.var.scoped`, a `Writer` from `scoped(viewer)` or `writerIn`): anything else, the database included,
   * throws. Undefined for a Document that Viewer cannot see. No password is ever returned.
   */
  document(read: { selectFrom: Writer<DocumentTables>['selectFrom'] }, id: string): Promise<DocumentFile | undefined>
  /**
   * An hourly AI job of the Area's own, with its own model setting (ASK-20): `work` runs once a run for each Member, as them,
   * and asks the job's model under the run's limits (`core/ai/model-job.ts`). Mask what is sent (`masked`) and check every
   * reply (`answerOf`, then the Area's own checks).
   */
  modelJob<DB>(job: Job, work: (run: ModelRun<DB>) => Promise<void>): void
  /**
   * A job of the Area's own that asks no model, on the one jobs table: every `everyMs` (first at the first tick after start),
   * `work` runs once for each Member, as them.
   */
  memberJob<DB>(name: string, everyMs: number, work: (scoped: Scoped<DB>, late: () => boolean) => Promise<'more' | void>): void
  /**
   * A job about the Almirah's public data, not any Member's (the daily market prices, HLD-11): every `everyMs`, once (first at
   * the first tick after start). `work` has no Viewer: it reads and writes only `tables`, the ones it names here, asks the
   * internet only through `run.get` (null when the operator turned it off), and may read an operator's key. Returning `more`
   * runs it again at once (ADR 0004).
   */
  almirahJob<DB>(name: string, everyMs: number, tables: readonly (keyof DB & string)[], work: (run: AlmirahRun<DB>) => Promise<'more' | void>): void
  /** The day of the newest price a Viewer may know of, which Manage → Status shows (OPS-35): the Area that keeps prices says, through that Viewer's `scoped`. */
  latestPrices<DB>(read: (scoped: Scoped<DB>) => Promise<string | null>): void
  /**
   * The Area's read-only Ask tools and the records "Ask about this" starts from (ASK-2, ASK-5, `core/ask/ask.ts`). A tool
   * reads only through the `scoped` it is given, and returns nothing a model must not see: no ids, full numbers or raw text.
   */
  ask<DB>(asking: Asking<DB>): void
  /** A step of the Area's own on the "Get started" card (APP-24), shown after the core's Sources steps. */
  gettingStarted<DB>(step: Step<DB>): void
  /**
   * How the Area that keeps Holdings compares one Member's holdings as INDmoney states them, as that Member (HLD-24): run
   * by the daily INDmoney check with that Member's `scoped`. The Aggregator writes no record (ADR 0005): it may raise
   * Review items, keep EPF, NPS and PPF Balance snapshots (HLD-26) and confirm units that agree.
   */
  crossCheck<DB>(compare: (scoped: Scoped<DB>, holdings: AggregatorHolding[]) => Promise<void>): void
}

/** Where an Area that keeps prices says how Status reads the newest day (OPS-35). */
export interface LatestPrices {
  read?: (scoped: any) => Promise<string | null>
}

/** The Almirah's time zone when `.env` sets no `TZ` (OPS-6). */
export const ALMIRAH_TIME_ZONE = 'Asia/Kolkata'

/** `db` only builds each request's Viewer (`viewerOf`) and reads the Home currency: nothing handed out leads to it. */
export function createCore({ db, auth, visibility, now, capturing = createCapturing(), documents, timeZone = ALMIRAH_TIME_ZONE, modelJobs, asking, steps = [], prices = {}, crossChecks = {} }: { db: Db; auth: Auth; visibility: Visibility; now: () => number; capturing?: Captures; documents?: Documents; timeZone?: string; modelJobs?: ModelJobs; asking?: AskRegistry; steps?: Step<any>[]; prices?: LatestPrices; crossChecks?: CrossChecks }): Core {
  // An unknown zone throws here, at start, rather than on the first total.
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
  return {
    today: () => day.format(now()),
    at: (date, hour) => {
      // The zone's offset at an instant, from how that instant reads there.
      const offset = (instant: number) => {
        const parts = Object.fromEntries(clock.formatToParts(instant).map((part) => [part.type, Number(part.value)]))
        return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour! % 24, parts.minute!, parts.second!) - instant
      }
      const wall = Date.parse(`${date}T${String(hour).padStart(2, '0')}:00:00Z`)
      // Twice, so an offset that changes near the hour (daylight saving) settles.
      return wall - offset(wall - offset(wall))
    },
    captures: capturing.add,
    document: async (read, id) => {
      if (!visibility.issued(read)) throw new Error('core.document reads only through a reader from scoped(viewer), so a Document is seen only as its Viewer may see it (HH-23).')
      if (!documents) throw new Error('This core was made without Documents.')
      return documents.read(read, id)
    },
    declare: visibility.declare,
    modelJob: (job, work) => {
      if (!modelJobs) throw new Error('This core was made without model jobs.')
      modelJobs.define(job, work)
    },
    memberJob: (name, everyMs, work) => {
      if (!modelJobs) throw new Error('This core was made without jobs.')
      modelJobs.each(name, everyMs, work)
    },
    almirahJob: (name, everyMs, tables, work) => {
      if (!modelJobs) throw new Error('This core was made without jobs.')
      modelJobs.almirah(name, everyMs, tables, work)
    },
    latestPrices: (read) => {
      prices.read = read
    },
    ask: (tools) => {
      if (!asking) throw new Error('This core was made without Ask.')
      asking.add(tools)
    },
    gettingStarted: (step) => void steps.push(step),
    crossCheck: (compare) => {
      crossChecks.compare = compare
    },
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

export type { Capturing, Extraction, NewCapture, Rule } from './sources/capturing.ts'
export type { DocumentFile, DocumentTables } from './documents/documents.ts'
export type { TextItem } from './documents/pdf.ts'
export type { Placed } from './documents/made-up-pdf.ts'
export { settled, type ReviewTables } from './review/review.ts'
export { answerOf, holdsSecret, masked } from './sources/hourly.ts'
export { maskedNumbers } from './sources/capturing.ts'
export type { AlmirahRun, ModelRun, OperatorKey } from './ai/model-job.ts'
export type { Asking, Link, Tool, ToolResult, ToolRun, About, Reader, Used } from './ask/ask.ts'
export type { Step } from './onboarding/onboarding.ts'
export type { Outbound, OutboundInit, Reply } from './outbound.ts'
export type { AggregatorHolding, AssetType } from './sources/indmoney.ts'
export { SafeError } from './safe-error.ts'
