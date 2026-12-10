import type { Db } from '../db/open.ts'
import type { Jobs } from '../jobs/jobs.ts'
import { viewerOf } from '../people/viewer.ts'
import { RUN_CALLS, RUN_MS } from '../sources/hourly.ts'
import type { Scoped, Visibility } from '../visibility/visibility.ts'
import { Unavailable, type Job, type Models } from './models.ts'

/** What an Area's model job is given for one Member, each run (ADR 0006, ASK-20). */
export interface ModelRun<DB> {
  /** The Member's own view: the job reads and writes only what they may (HH-23). */
  scoped: Scoped<DB>
  /** The Almirah's Persons' names as this Member sees them: hide them with `masked` before anything goes to a model (ASK-16). */
  names: string[]
  /** Whether the job's model setting is local-only (ASK-21). */
  localOnly: boolean
  /** One request to the job's model, under the run's budget and deadline. Treat `complete: false` as no answer. */
  ask(system: string, prompt: string): Promise<{ text: string; model: string; complete: boolean }>
}

/** A run has done what it may: the rest waits for the next one. */
class RunOver extends Error {}

/**
 * The hourly AI jobs Areas define (ASK-20), such as Finance's Categorise: each run, the work runs once for each Member who
 * has not left, as them. A run makes at most RUN_CALLS model calls, through `models.ask`, and stops asking after RUN_MS;
 * when it has, or no model answers, each `ask` throws, which ends that Member's work quietly; the next Member's still runs,
 * and what was not asked waits for the next run, as the hourly mail job does (CAP-25). Do what needs no model first.
 */
export function createModelJobs({ db, visibility, models, jobs, log, now }: { db: Db; visibility: Visibility; models: Models; jobs: Jobs; log: (line: string) => void; now: () => number }) {
  const defined: Job[] = []
  const plain: [name: string, everyMs: number][] = []
  return {
    /**
     * A job of an Area's own that asks no model, such as Finance's daily Bills job: on the same jobs table, every `everyMs`,
     * `work` runs once for each Member who has not left, as them, so it reads and writes only what they may (HH-23).
     */
    each<DB>(name: string, everyMs: number, work: (scoped: Scoped<DB>) => Promise<void>) {
      plain.push([name, everyMs])
      jobs.define(name, async () => {
        for (const member of await db.selectFrom('member').select(['personId', 'role']).where('left_at', 'is', null).orderBy('personId').execute()) {
          await work(visibility.scoped<DB>(await viewerOf(db, member)))
        }
      })
    },
    define<DB>(job: Job, work: (run: ModelRun<DB>) => Promise<void>) {
      defined.push(job)
      jobs.define(job, async () => {
        const budget = { calls: RUN_CALLS }
        const until = now() + RUN_MS
        // Once the model cannot be asked, every later ask in this run says so at once; each Member's work still runs, so what
        // it does without a model (an Area's rules, a catch-up) is never starved by what it asks (review finding 10).
        let over: RunOver | Unavailable | undefined
        const ask = async (system: string, prompt: string) => {
          if (!over && now() > until) over = new RunOver()
          if (over) throw over
          try {
            return await models.ask(job, { system, prompt }, budget)
          } catch (e) {
            if (e instanceof Unavailable) over = e
            throw e
          }
        }
        const { localOnly } = await models.settingOf(job)
        for (const member of await db.selectFrom('member').select(['personId', 'role']).where('left_at', 'is', null).orderBy('personId').execute()) {
          const viewer = await viewerOf(db, member)
          const names = (await visibility.scoped<{ person: { name: string } }>(viewer).selectFrom('person').select('name').execute()).map((person) => person.name)
          try {
            await work({ scoped: visibility.scoped<DB>(viewer), names, localOnly, ask })
          } catch (e) {
            if (!(e instanceof RunOver || e instanceof Unavailable)) throw e
          }
        }
        if (over instanceof RunOver) log(`The ${job} job reached its limit for one run; the rest waits for the next run.`)
        else if (over) log(`${over.message} Its work waits for the next run.`)
      })
    },
    /** Schedules every job defined: the model jobs hourly, the others as they asked. Call once the Areas are registered, at every start. */
    async schedule() {
      for (const job of defined) await jobs.every(job, 60 * 60_000)
      for (const [name, everyMs] of plain) await jobs.every(name, everyMs)
    },
  }
}
export type ModelJobs = ReturnType<typeof createModelJobs>
