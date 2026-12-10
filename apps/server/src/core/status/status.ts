import { statfs } from 'node:fs/promises'
import { Hono } from 'hono'
import type { Core, SignedIn } from '../core.ts'
import type { Database } from '../db/open.ts'
import type { Jobs } from '../jobs/jobs.ts'
import type { Backups } from '../backups/backups.ts'

type StatusTables = Pick<Database, 'gmail_connection' | 'person' | 'backup_target'>

/**
 * Each job by what it does, in words a Member reads (OPS-35), and whose work it is: the Almirah's, shown to every Full Member,
 * or one Member's (its payload's `personId`), shown only to those who see that Member's Private records. A job not listed
 * here is never shown; a test fails for any defined job missing from it.
 */
const JOBS = new Map<string, { words: string; of: 'almirah' | 'member' }>([
  ['gmail-fetch-all', { words: 'Checking every Gmail inbox for new mail', of: 'almirah' }],
  ['gmail-fetch', { words: 'Fetching mail from Gmail', of: 'member' }],
  ['hourly-mail', { words: 'Reading mail no rule read', of: 'almirah' }],
  ['sender-discovery', { words: 'Looking for senders to track', of: 'almirah' }],
  ['backup-documents', { words: 'Copying Documents to the backup targets', of: 'almirah' }],
  ['backup-snapshot', { words: 'Sending the nightly Snapshot', of: 'almirah' }],
  ['backup-check', { words: 'Checking the backup targets', of: 'almirah' }],
  ['parse-fallback', { words: 'Reading mail no rule read', of: 'almirah' }],
  ['categorise', { words: 'Suggesting Payees and Categories', of: 'almirah' }],
  ['discovery', { words: 'Looking for senders to track', of: 'almirah' }],
])
const named = (of: 'almirah' | 'member') => [...JOBS].filter(([, job]) => job.of === of).map(([name]) => name)

const DAY = 24 * 60 * 60_000
/** Where OPS-30 looks for a newer release: the repo's latest published one. */
const LATEST = 'https://api.github.com/repos/joedomv/almirah/releases/latest'

/** Whether a newer release than the running one exists (OPS-30). Not checked: GitHub was not asked, or did not answer. */
export type Release = { releaseChecked: boolean; newerRelease: string | null }
export const notChecked = async (): Promise<Release> => ({ releaseChecked: false, newerRelease: null })

const parts = (version: string) => /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version)?.slice(1).map(Number)

/**
 * OPS-30: asks GitHub for the latest release at most once a day, when Status is opened. Nothing is downloaded and nothing
 * updates by itself; the request carries no cookie and no Almirah data. A failure is not kept, so the next look asks again.
 */
export function releaseCheck(fetch: (url: string, init?: RequestInit) => Promise<Response>, now: () => number) {
  let known: { at: number; latest: number[] | null } | undefined
  const latest = async () => {
    if (known && now() - known.at < DAY) return known.latest
    const res = await fetch(LATEST, { headers: { accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(5_000) })
    // None published yet.
    if (res.status === 404) known = { at: now(), latest: null }
    else {
      const body: unknown = res.ok ? await res.json() : null
      const tag = body && typeof body === 'object' && 'tag_name' in body && typeof body.tag_name === 'string' ? parts(body.tag_name) : undefined
      if (!tag) return undefined
      known = { at: now(), latest: tag }
    }
    return known.latest
  }
  return async (version: string): Promise<Release> => {
    const newest = await latest().catch(() => undefined)
    const running = parts(version)
    if (newest === undefined || !running) return { releaseChecked: false, newerRelease: null }
    // The first of major, minor and patch that differs decides.
    const at = newest ? newest.findIndex((n, i) => n !== running[i]) : -1
    const newer = newest && at >= 0 && newest[at]! > running[at]! ? newest.join('.') : null
    return { releaseChecked: true, newerRelease: newer }
  }
}

/**
 * Manage → Status (OPS-30, OPS-35), a Full Member's (APP-15). It changes nothing. A failed job is shown by what it does
 * and a reason the server words itself: its stored message can name a sender, a subject or a file, so it never leaves here.
 */
export function statusRoutes({
  core,
  jobs,
  backups,
  version,
  dataDir,
  latestPrices,
  release,
}: {
  core: Core
  jobs: Jobs
  backups: Backups
  version: string
  /** Where the database and Documents are kept: its disk's free space is shown. */
  dataDir: string
  /** The day of the newest price, `YYYY-MM-DD`, or null while there is none. */
  latestPrices: () => Promise<string | null>
  release: (version: string) => Promise<Release>
}) {
  return new Hono<SignedIn<StatusTables>>().get('/', core.signedIn<StatusTables>('full'), async (c) => {
    const { viewer } = c.var
    const failures = await jobs.recentFailures({ almirah: named('almirah'), member: named('member'), personIds: [viewer.personId, ...viewer.guardianOf] })
    const failedJobs = failures.map((job) => ({
      job: JOBS.get(job.name)!.words,
      reason: job.stopped ? 'The server stopped during its last try.' : `It failed on each of its ${job.attempts} tries.`,
      tries: job.attempts,
    }))
    const targets = (await c.var.scoped.selectFrom('backup_target').selectAll().orderBy('added_at').execute()).map((row) => ({
      name: row.name,
      lastSnapshotAt: row.last_snapshot_at,
      lastCopyAt: row.last_copy_at,
      ...backups.failing(row),
      // OPS-22: what the weekly check found missing.
      checkedAt: row.checked_at,
      missing: row.missing,
    }))
    // As Manage → Sources shows them, through the same rule: never the connection's errors, which are not kept.
    const connections = await c.var.scoped
      .selectFrom('gmail_connection')
      .innerJoin('person', 'person.id', 'gmail_connection.person_id')
      .select(['person.name', 'gmail_connection.address', 'gmail_connection.status'])
      .orderBy('person.name')
      .execute()
    const disk = await statfs(dataDir)
    return c.json({ version, ...(await release(version)), freeBytes: disk.bavail * disk.bsize, targets, connections, failedJobs, latestPrices: await latestPrices() }, 200)
  })
}
