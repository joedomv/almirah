import { Hono } from 'hono'
import type { Core, SignedIn } from '../core.ts'
import type { Database } from '../db/open.ts'
import type { Jobs } from '../jobs/jobs.ts'
import type { Backups } from '../backups/backups.ts'

type StatusTables = Pick<Database, 'gmail_connection' | 'person' | 'backup_target'>

/** Each job by what it does, in words a Member reads (OPS-35). A job not listed here is "A background job". */
const JOBS: Record<string, string> = {
  'gmail-fetch-all': 'Checking every Gmail inbox for new mail',
  'gmail-fetch': 'Fetching mail from Gmail',
  'hourly-mail': 'Reading mail no rule read',
  'sender-discovery': 'Looking for senders to track',
  'backup-documents': 'Copying Documents to the backup targets',
  'backup-snapshot': 'Sending the nightly Snapshot',
  'backup-check': 'Checking the backup targets',
  'parse-fallback': 'Reading mail no rule read',
  categorise: 'Suggesting Payees and Categories',
  discovery: 'Looking for senders to track',
  ask: 'Answering a question',
}

/** What the runner stores when the server stopped during a job's last try (`jobs.ts`). */
const STOPPED = 'The server stopped during this try.'

/**
 * Manage → Status (OPS-30, OPS-35), a Full Member's (APP-15). It changes nothing. A failed job is shown by what it does
 * and a reason the server words itself: its stored message can name a sender, a subject or a file, so it never leaves here.
 */
export function statusRoutes({ core, jobs, backups, version }: { core: Core; jobs: Jobs; backups: Backups; version: string }) {
  return new Hono<SignedIn<StatusTables>>().get('/', core.signedIn<StatusTables>('full'), async (c) => {
    const failedJobs = (await jobs.failed()).map((job) => ({
      job: JOBS[job.name] ?? 'A background job',
      reason: job.error === STOPPED ? 'The server stopped during its last try.' : `It failed on each of its ${job.attempts} tries.`,
      tries: job.attempts,
    }))
    const targets = (await c.var.scoped.selectFrom('backup_target').selectAll().orderBy('added_at').execute()).map((row) => ({
      name: row.name,
      lastSnapshotAt: row.last_snapshot_at,
      lastCopyAt: row.last_copy_at,
      ...backups.failing(row),
    }))
    // As Manage → Sources shows them, through the same rule: never the connection's errors, which are not kept.
    const connections = await c.var.scoped
      .selectFrom('gmail_connection')
      .innerJoin('person', 'person.id', 'gmail_connection.person_id')
      .select(['person.name', 'gmail_connection.address', 'gmail_connection.status'])
      .orderBy('person.name')
      .execute()
    return c.json({ version, targets, connections, failedJobs }, 200)
  })
}
