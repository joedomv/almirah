import { DEMO_LINE } from '../demo.ts'
import { statfs } from 'node:fs/promises'
import { Hono } from 'hono'
import { sql } from 'kysely'
import type { Core, SignedIn } from '../core.ts'
import type { Database, Db } from '../db/open.ts'
import type { Jobs } from '../jobs/jobs.ts'
import type { Backups } from '../backups/backups.ts'
import type { Scoped } from '../visibility/visibility.ts'

type StatusTables = Pick<Database, 'gmail_connection' | 'person' | 'backup_target' | 'indmoney_connection'>

/**
 * Each job by what it does, in words a Member reads (OPS-35), and whose work it is: the Almirah's, shown to every Full Member,
 * or one Member's (its payload's `personId`), shown only to those who see that Member's Private records. A job not listed
 * here is never shown; a test fails for any defined job missing from it.
 */
// `self`: shown only to the Member it ran for, not their Guardians: work on a record held for them alone (INDmoney, spec Data).
const JOBS = new Map<string, { words: string; of: 'almirah' | 'member' | 'self' }>([
  ['gmail-fetch-all', { words: 'Checking every Gmail inbox for new mail', of: 'almirah' }],
  ['gmail-fetch', { words: 'Fetching mail from Gmail', of: 'member' }],
  ['hourly-mail', { words: 'Reading mail no rule read', of: 'almirah' }],
  ['sender-discovery', { words: 'Looking for senders to track', of: 'almirah' }],
  ['sender-found-all', { words: 'Looking for the built-in senders in every inbox', of: 'almirah' }],
  ['sender-found', { words: 'Looking for the built-in senders in your inbox', of: 'self' }],
  ['backup-documents', { words: 'Copying Documents to the backup targets', of: 'almirah' }],
  ['backup-snapshot', { words: 'Sending the nightly Snapshot', of: 'almirah' }],
  ['backup-check', { words: 'Checking the backup targets', of: 'almirah' }],
  ['categorise', { words: 'Suggesting Payees and Categories', of: 'almirah' }],
  ['bills-daily', { words: 'Rolling Bills over to their next Cycles', of: 'almirah' }],
  ['statement-balances', { words: 'Checking statements\' balances', of: 'almirah' }],
  ['statements', { words: 'Reading statements from Documents', of: 'almirah' }],
  ['account-values', { words: 'Working out what each Account was worth each day', of: 'almirah' }],
  ['market-prices', { words: 'Fetching the day\'s prices and exchange rates', of: 'almirah' }],
  ['model-eval', { words: 'Trying a chosen model on the made-up family\'s questions', of: 'almirah' }],
  ['indmoney-check-all', { words: 'Starting the daily INDmoney checks', of: 'almirah' }],
  ['indmoney-check', { words: 'Checking your holdings against INDmoney', of: 'self' }],
])
/** The jobs Status can name: exactly those the server defines (final review, health 13). */
export const statusJobs = [...JOBS.keys()]
const named = (of: 'almirah' | 'member' | 'self') => [...JOBS].filter(([, job]) => job.of === of).map(([name]) => name)

const DAY = 24 * 60 * 60_000
/** Where OPS-30 looks for a newer release: the repo's latest published one. */
const LATEST = 'https://api.github.com/repos/joedomv/almirah/releases/latest'
/** GitHub's answer is read no further than this: a release's JSON is a few kilobytes. */
const MAX_REPLY = 256 * 1024
/** In `meta`: when the last check started, and what it found: a version, `none` published, or `failed`. */
const CHECKED_AT = 'release_checked_at'
const FOUND = 'release_found'

/** Whether a newer release than the running one exists (OPS-30): checks off, the last check failed, or done. */
export type Release = { releaseCheck: 'off' | 'failed' | 'done'; newerRelease: string | null }
export const releaseOff = async (): Promise<Release> => ({ releaseCheck: 'off', newerRelease: null })

type Checking = { db: Db; fetch: (url: string, init?: RequestInit) => Promise<Response>; now: () => number }

/** `RELEASE_CHECK` from `.env`: only `on` turns the check on; anything else never contacts GitHub (OPS-30). */
export const releaseFrom = (setting: string | undefined, checking: Checking) => (setting === 'on' ? releaseCheck(checking) : releaseOff)

const parts = (version: string) => /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(version)?.slice(1).map(Number)

/** The newest published version, or `none`; throws for anything else, and for a reply over MAX_REPLY, read no further. */
async function askGitHub(fetch: Checking['fetch']): Promise<string> {
  // A generic name: no version and no install id (GitHub requires a User-Agent).
  const res = await fetch(LATEST, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'almirah-server' }, redirect: 'error', signal: AbortSignal.timeout(5_000) })
  if (res.status === 404) {
    await res.body?.cancel()
    return 'none'
  }
  if (!res.ok || !res.body) throw new Error('GitHub did not answer with a release.')
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  for (let size = 0; ; ) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_REPLY) {
      await reader.cancel()
      throw new Error('GitHub answered more than a release.')
    }
    chunks.push(value)
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString())
  const tag = body && typeof body === 'object' && 'tag_name' in body && typeof body.tag_name === 'string' ? parts(body.tag_name) : undefined
  if (!tag) throw new Error('GitHub named no version.')
  return tag.join('.')
}

/**
 * OPS-30, when `RELEASE_CHECK=on`: asks GitHub for the latest release when Status is opened, at most once a day for the
 * database, whatever the outcome. The day's attempt is reserved in one write before the request, so restarts and other
 * runs on the same data never ask again sooner, and Status opened twice at once shares one request.
 */
export function releaseCheck({ db, fetch, now }: Checking) {
  const store = (key: string, value: string) => db.insertInto('meta').values({ key, value }).onConflict((c) => c.column('key').doUpdateSet({ value })).execute()
  const run = async () => {
    const at = now()
    const reserved = await db
      .insertInto('meta')
      .values({ key: CHECKED_AT, value: String(at) })
      .onConflict((c) => c.column('key').doUpdateSet({ value: String(at) }).where(sql<boolean>`cast(meta.value as integer) <= ${at - DAY}`))
      .executeTakeFirst()
    if (reserved.numInsertedOrUpdatedRows === 1n) await store(FOUND, await askGitHub(fetch).catch(() => 'failed'))
  }
  let asking: Promise<void> | undefined
  return async (version: string): Promise<Release> => {
    asking ??= run().finally(() => {
      asking = undefined
    })
    await asking
    const found = (await db.selectFrom('meta').select('value').where('key', '=', FOUND).executeTakeFirst())?.value
    const newest = found === 'none' ? null : found && parts(found)
    const running = parts(version)
    if (newest === undefined || !running) return { releaseCheck: 'failed', newerRelease: null }
    // The first of major, minor and patch that differs decides.
    const at = newest ? newest.findIndex((n, i) => n !== running[i]) : -1
    return { releaseCheck: 'done', newerRelease: newest && at >= 0 && newest[at]! > running[at]! ? newest.join('.') : null }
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
  demo,
  dataDir,
  latestPrices,
  release,
  timeZone,
}: {
  core: Core
  jobs: Jobs
  backups: Backups
  version: string
  /** Whether this is a demo Almirah: Status says so (review finding 1). */
  demo: () => Promise<boolean>
  /** Where the database and Documents are kept: its disk's free space is shown. */
  dataDir: string
  /** The day of the newest price of anything this Viewer sees held, `YYYY-MM-DD`, or null while there is none. */
  latestPrices: (scoped: Scoped<StatusTables>) => Promise<string | null>
  release: (version: string) => Promise<Release>
  /** The Almirah's time zone (OPS-6): the screen shows every time in it, and names it. */
  timeZone: string
}) {
  return new Hono<SignedIn<StatusTables>>().get('/', core.signedIn<StatusTables>('full'), async (c) => {
    const { viewer } = c.var
    const failures = await jobs.recentFailures({ almirah: named('almirah'), member: named('member'), personIds: [viewer.personId, ...viewer.guardianOf], self: { names: named('self'), personId: viewer.personId } })
    const failedJobs = failures.map((job) => ({
      job: JOBS.get(job.name)!.words,
      reason: job.stopped ? 'The server stopped during its last try.' : `It failed on each of its ${job.attempts} tries.`,
      tries: job.attempts,
    }))
    const targets = (await c.var.scoped.selectFrom('backup_target').selectAll().orderBy('added_at').execute()).map((row) => ({
      id: row.id,
      name: row.name,
      // Told apart by it when two targets share a name, as Manage → Backups shows them.
      folder: row.folder,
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
      .select(['gmail_connection.id', 'person.name', 'gmail_connection.address', 'gmail_connection.status'])
      .orderBy('person.name')
      .execute()
    // The Viewer's own INDmoney connection only: held for them, so no other Member's is ever read (HLD-23).
    const own = await c.var.scoped.selectFrom('indmoney_connection').select(['id', 'status', 'checked_at']).where('person_id', '=', viewer.personId).executeTakeFirst()
    const indmoney = own ? { id: own.id, status: own.status, checkedAt: own.checked_at } : null
    const disk = await statfs(dataDir)
    return c.json({ version, demo: (await demo()) ? DEMO_LINE : null, ...(await release(version)), freeBytes: disk.bavail * disk.bsize, timeZone, jobsRunning: jobs.alive(), targets, connections, indmoney, failedJobs, latestPrices: await latestPrices(c.var.scoped) }, 200)
  })
}
