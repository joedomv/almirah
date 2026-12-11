import { sql, type Kysely } from 'kysely'
import { newId } from '../db/id.ts'
import type { Database, Db } from '../db/open.ts'
import { safeMessage } from '../safe-error.ts'

const MINUTE = 60_000
/** A job is tried this many times in all, then marked failed (OPS-32). A try cut off by a crash counts. */
const TRIES = 5
/** How long a claimed job is its runner's alone. Past it, the runner is taken to have stopped mid-try. */
const LEASE = 10 * MINUTE
/** With no progress for this long, the runner is not alive (OPS-34). */
const STUCK_AFTER = 10 * MINUTE
/** The error kept for a job whose last try was cut off by the server stopping. */
export const STOPPED = 'The server stopped during this try.'

export interface Jobs {
  /** Names the code that runs a job. A job whose name has no handler waits until one is defined. `P` is what `enqueue` was given for it, as JSON. */
  /** `gaveUp`, if given, runs once when a job of `name` fails for good (OPS-32), so its owner can record what it means. */
  define<P = unknown>(name: string, handler: (payload: P) => Promise<void>, gaveUp?: (payload: P) => Promise<void>): void
  /** Queues a job. Given `within`, a transaction, the job exists only if that transaction commits. */
  enqueue(name: string, payload: unknown, within?: Kysely<Database>): Promise<void>
  /**
   * Runs the job `name` every `ms`, from a schedule kept in the database (OPS-33). Call it at every start:
   * an existing schedule keeps its next run, so runs missed while the server was down happen once.
   */
  every(name: string, ms: number): Promise<void>
  /** Runs every schedule and job that is due, one job at a time. The loop calls it; tests call it with a moved clock. */
  tick(): Promise<void>
  /** Every job that failed for good, with its kept error: server bookkeeping and tests, never an answer. */
  failed(): Promise<{ name: string; attempts: number; error: string | null }[]>
  /**
   * For Status (OPS-32, OPS-35): the newest `limit` failures of the jobs named in `almirah`, and of those in `member` whose
   * payload's `personId` is one of `personIds`. Never the kept error: only whether the server stopped during the last try.
   */
  recentFailures(shown: { almirah: string[]; member: string[]; personIds: readonly string[]; self?: { names: string[]; personId: string } }, limit?: number): Promise<{ name: string; attempts: number; stopped: boolean }[]>
  /** The payloads of one Person's jobs of `name` still waiting or running, such as their history still loading (APP-30). No other Person's is read. */
  queuedFor(name: string, personId: string): Promise<unknown[]>
  /** The names of the jobs defined so far. */
  names(): string[]
  /** Starts the loop, ticking every `intervalMs`. */
  start(intervalMs?: number): void
  stop(): void
  /**
   * The server is stopping: claims nothing more, and waits for the job in hand until `deadline`. One still running then
   * is put back as it was, its try not counted, to run again at the next start.
   */
  shutdown(deadline: Promise<void>): Promise<void>
  /** True while the loop is started and has made progress in the last ten minutes: what `/healthz` reports (OPS-34). */
  alive(): boolean
}

export interface JobsOptions {
  db: Db
  /** The wall clock: when jobs and schedules are due. */
  now: () => number
  /** A clock that never jumps, for measuring progress. */
  monotonic?: () => number
  log: (line: string) => void
}

/**
 * The job runner (OPS-31 to OPS-33): a jobs table in the Almirah's own SQLite, run inside the server process.
 * Every claim is a conditional write, so two runners on one database (a restart that overlaps) never run a job twice
 * or turn one missed schedule into two jobs. Why not `@boringnode/queue`: ADR 0001.
 */
export function createJobs({ db, now, monotonic = () => performance.now(), log }: JobsOptions): Jobs {
  // A payload is what the job's own code enqueued, read back from JSON: its handler names its type.
  const handlers = new Map<string, (payload: any) => Promise<void>>()
  const gaveUps = new Map<string, (payload: any) => Promise<void>>()
  /** A job failed for good: its owner's `gaveUp` runs; its own failure is only logged, never retried. */
  const gaveUp = async (name: string, payload: string) => {
    try {
      await gaveUps.get(name)?.(JSON.parse(payload))
    } catch (e) {
      log(`After job ${name} failed for good, recording it failed: ${safeMessage(e)}`)
    }
  }
  let timer: ReturnType<typeof setInterval> | undefined
  let busy = false
  // Set once the server is stopping: nothing more is claimed.
  let stopping = false
  let ticking: Promise<void> = Promise.resolve()
  // The job this runner is running, so a shutdown can put it back.
  let inHand: { id: string; attempts: number } | undefined
  // When the runner last got through its own queries: what `alive` measures.
  let progress = monotonic()

  const enqueue = async (name: string, payload: unknown, within: Kysely<Database> = db) => {
    await within.insertInto('job').values({ id: newId(), name, payload: JSON.stringify(payload ?? null), run_at: now() }).execute()
  }

  /** Turns every due schedule into one job, however many runs were missed. Only the runner that moves the schedule on adds it. */
  const schedulesDue = async () => {
    const due = await db.selectFrom('job_schedule').selectAll().where('next_run_at', '<=', now()).execute()
    for (const schedule of due) {
      await db.transaction().execute(async (trx) => {
        const moved = await trx
          .updateTable('job_schedule')
          .set({ next_run_at: now() + schedule.every_ms })
          .where('id', '=', schedule.id)
          .where('next_run_at', '=', schedule.next_run_at)
          .executeTakeFirst()
        if (moved.numUpdatedRows === 1n) await enqueue(schedule.id, null, trx)
      })
    }
  }

  /** Jobs whose runner stopped mid-try: that try counts (OPS-32), so the fifth is the last. */
  const recoverExpired = async () => {
    const expired = await db.selectFrom('job').select(['id', 'attempts', 'name', 'payload']).where('status', '=', 'running').where('lease_until', '<', now()).execute()
    for (const job of expired) {
      const next = job.attempts < TRIES ? { status: 'pending' as const, run_at: now() } : { status: 'failed' as const, error: STOPPED }
      const moved = await db.updateTable('job').set({ ...next, lease_until: null }).where('id', '=', job.id).where('status', '=', 'running').executeTakeFirst()
      if (next.status === 'failed' && moved.numUpdatedRows === 1n) await gaveUp(job.name, job.payload)
    }
  }

  /** The next due job this runner can run, claimed for it alone; undefined when there is none. */
  const claimNext = async () => {
    for (;;) {
      if (stopping) return undefined
      const job = await db
        .selectFrom('job')
        .selectAll()
        .where('status', '=', 'pending')
        .where('run_at', '<=', now())
        .where('name', 'in', [...handlers.keys(), ''])
        .orderBy('run_at')
        .orderBy('id')
        .executeTakeFirst()
      if (!job) return undefined
      const claimed = await db
        .updateTable('job')
        .set({ status: 'running', attempts: job.attempts + 1, lease_until: now() + LEASE })
        .where('id', '=', job.id)
        .where('status', '=', 'pending')
        .executeTakeFirst()
      // Another runner took it first: look again.
      if (claimed.numUpdatedRows === 1n) return { ...job, attempts: job.attempts + 1 }
    }
  }

  const run = async (job: NonNullable<Awaited<ReturnType<typeof claimNext>>>) => {
    inHand = job
    try {
      // claimNext picks only jobs that have a handler.
      await handlers.get(job.name)!(JSON.parse(job.payload))
      await db.deleteFrom('job').where('id', '=', job.id).execute()
      // The same job works again (for the same Member, if it is one Member's): its earlier failures are over (OPS-35).
      await db.deleteFrom('job').where('status', '=', 'failed').where('name', '=', job.name).where(sql<boolean>`json_extract(payload, '$.personId') is json_extract(${job.payload}, '$.personId')`).execute()
    } catch (e) {
      const error = safeMessage(e)
      log(`Job ${job.name} failed (try ${job.attempts} of ${TRIES}): ${error}`)
      // Waits of 1, 2, 4 and 8 minutes between tries.
      const retry = job.attempts < TRIES ? { status: 'pending' as const, run_at: now() + MINUTE * 2 ** (job.attempts - 1) } : { status: 'failed' as const }
      await db.updateTable('job').set({ ...retry, error, lease_until: null }).where('id', '=', job.id).execute()
      if (retry.status === 'failed') await gaveUp(job.name, job.payload)
    } finally {
      inHand = undefined
    }
  }

  const tick = () => {
    if (busy) return Promise.resolve()
    busy = true
    ticking = ticked()
    return ticking
  }
  const ticked = async () => {
    try {
      await recoverExpired()
      await schedulesDue()
      for (let job = await claimNext(); job; job = await claimNext()) {
        progress = monotonic()
        await run(job)
      }
      progress = monotonic()
    } finally {
      busy = false
    }
  }

  return {
    define: (name, handler, failed) => {
      handlers.set(name, handler)
      if (failed) gaveUps.set(name, failed)
    },
    enqueue,
    async every(name, ms) {
      await db
        .insertInto('job_schedule')
        .values({ id: name, every_ms: ms, next_run_at: now() })
        .onConflict((c) => c.column('id').doUpdateSet({ every_ms: ms }))
        .execute()
    },
    tick,
    failed: () => db.selectFrom('job').select(['name', 'attempts', 'error']).where('status', '=', 'failed').orderBy('id').execute(),
    async recentFailures({ almirah, member, personIds, self = { names: [], personId: '' } }, limit = 20) {
      const rows = await db
        .selectFrom('job')
        .select(['name', 'attempts', sql<number>`error is ${STOPPED}`.as('stopped')])
        .where('status', '=', 'failed')
        .where((eb) =>
          eb.or([
            eb('name', 'in', almirah),
            eb.and([eb('name', 'in', member), eb(sql<string>`json_extract(payload, '$.personId')`, 'in', personIds)]),
            eb.and([eb('name', 'in', self.names), eb(sql<string>`json_extract(payload, '$.personId')`, '=', self.personId)]),
          ]),
        )
        .orderBy('id', 'desc')
        .limit(limit)
        .execute()
      return rows.map((row) => ({ ...row, stopped: row.stopped === 1 }))
    },
    queuedFor: async (name, personId) =>
      (await db.selectFrom('job').select('payload').where('name', '=', name).where('status', '!=', 'failed').where(sql<string>`json_extract(payload, '$.personId')`, '=', personId).execute()).map((job): unknown => JSON.parse(job.payload)),
    names: () => [...handlers.keys()],
    start(intervalMs = 5_000) {
      if (timer) return
      progress = monotonic()
      timer = setInterval(() => {
        tick().catch((e: unknown) => log(`The job runner could not run: ${safeMessage(e)}`))
      }, intervalMs)
      // It must not keep the process alive. Node's timer has `unref`; the client's type check sees the DOM's number.
      const handle: { unref?: () => void } = Object(timer)
      handle.unref?.()
    },
    stop() {
      clearInterval(timer)
      timer = undefined
    },
    async shutdown(deadline) {
      stopping = true
      clearInterval(timer)
      timer = undefined
      await Promise.race([ticking.catch(() => undefined), deadline])
      const job = inHand
      if (job) await db.updateTable('job').set({ status: 'pending', attempts: job.attempts - 1, lease_until: null, run_at: now() }).where('id', '=', job.id).where('status', '=', 'running').execute()
    },
    alive: () => timer !== undefined && monotonic() - progress < STUCK_AFTER,
  }
}
