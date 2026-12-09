import { newId } from '../db/id.ts'
import type { Db } from '../db/open.ts'

const MINUTE = 60_000
/** A job is tried this many times in all, then marked failed (OPS-32). */
const TRIES = 5
/** A tick held longer than this by one job means the runner is stuck (OPS-34). */
const STUCK_AFTER = 10 * MINUTE

export interface Jobs {
  /** Names the code that runs a job. A job whose name has no handler waits until one is defined. `P` is what `enqueue` was given for it, as JSON. */
  define<P = unknown>(name: string, handler: (payload: P) => Promise<void>): void
  enqueue(name: string, payload: unknown): Promise<void>
  /**
   * Runs the job `name` every `ms`, from a schedule kept in the database (OPS-33). Call it at every start:
   * an existing schedule keeps its next run, so runs missed while the server was down happen once.
   */
  every(name: string, ms: number): Promise<void>
  /** Runs every schedule and job that is due, one job at a time. The loop calls it; tests call it with a moved clock. */
  tick(): Promise<void>
  /** Jobs that failed for good, for Status (OPS-32, OPS-35). */
  failed(): Promise<{ name: string; attempts: number; error: string | null }[]>
  /** Starts the loop, ticking every `intervalMs`. */
  start(intervalMs?: number): void
  stop(): void
  /** True while the loop is started and no job has held it too long: what `/healthz` reports (OPS-34). */
  alive(): boolean
}

/**
 * The job runner (OPS-31 to OPS-33): a jobs table in the Almirah's own SQLite, run inside the server process.
 * ADR 0001 named `@boringnode/queue`; its QueueManager and Worker are one per process, and this server's tests run
 * several Almirahs in one process, so this is the ADR's fallback.
 */
export function createJobs({ db, now, log }: { db: Db; now: () => number; log: (line: string) => void }): Jobs {
  // A payload is what the job's own code enqueued, read back from JSON: its handler names its type.
  const handlers = new Map<string, (payload: any) => Promise<void>>()
  let timer: ReturnType<typeof setInterval> | undefined
  // When the tick in progress started; undefined between ticks.
  let busySince: number | undefined
  let recovered = false

  const enqueue = async (name: string, payload: unknown) => {
    await db.insertInto('job').values({ id: newId(), name, payload: JSON.stringify(payload ?? null), run_at: now() }).execute()
  }

  /** Turns every due schedule into one job, however many runs were missed. */
  const schedulesDue = async () => {
    const due = await db.selectFrom('job_schedule').selectAll().where('next_run_at', '<=', now()).execute()
    for (const schedule of due) {
      await db.transaction().execute(async (trx) => {
        await trx.updateTable('job_schedule').set({ next_run_at: now() + schedule.every_ms }).where('id', '=', schedule.id).execute()
        await trx.insertInto('job').values({ id: newId(), name: schedule.id, payload: 'null', run_at: now() }).execute()
      })
    }
  }

  const nextDue = () =>
    db
      .selectFrom('job')
      .selectAll()
      .where('status', '=', 'pending')
      .where('run_at', '<=', now())
      .where('name', 'in', [...handlers.keys(), ''])
      .orderBy('run_at')
      .orderBy('id')
      .executeTakeFirst()

  const runOne = async (job: NonNullable<Awaited<ReturnType<typeof nextDue>>>) => {
    const attempts = job.attempts + 1
    await db.updateTable('job').set({ status: 'running', attempts }).where('id', '=', job.id).execute()
    try {
      // nextDue picks only jobs that have a handler.
      await handlers.get(job.name)!(JSON.parse(job.payload))
      await db.deleteFrom('job').where('id', '=', job.id).execute()
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      log(`Job ${job.name} failed (try ${attempts} of ${TRIES}): ${error}`)
      // Waits of 1, 2, 4 and 8 minutes between tries.
      const retry = attempts < TRIES ? { status: 'pending' as const, run_at: now() + MINUTE * 2 ** (attempts - 1) } : { status: 'failed' as const }
      await db.updateTable('job').set({ ...retry, error }).where('id', '=', job.id).execute()
    }
  }

  const tick = async () => {
    if (busySince !== undefined) return
    busySince = now()
    try {
      if (!recovered) {
        // A job left running when the server last stopped is tried again.
        await db.updateTable('job').set({ status: 'pending' }).where('status', '=', 'running').execute()
        recovered = true
      }
      await schedulesDue()
      for (let job = await nextDue(); job; job = await nextDue()) await runOne(job)
    } finally {
      busySince = undefined
    }
  }

  return {
    define: (name, handler) => void handlers.set(name, handler),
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
    start(intervalMs = 5_000) {
      if (timer) return
      timer = setInterval(() => {
        tick().catch((e: unknown) => log(`The job runner could not run: ${e instanceof Error ? e.message : String(e)}`))
      }, intervalMs)
      // It must not keep the process alive. Node's timer has `unref`; the client's type check sees the DOM's number.
      const handle: { unref?: () => void } = Object(timer)
      handle.unref?.()
    },
    stop() {
      clearInterval(timer)
      timer = undefined
    },
    alive: () => timer !== undefined && (busySince === undefined || now() - busySince < STUCK_AFTER),
  }
}
