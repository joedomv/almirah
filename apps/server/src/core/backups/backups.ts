import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import SQLite from 'better-sqlite3'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import { sql } from 'kysely'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Database, Db } from '../db/open.ts'
import type { Jobs } from '../jobs/jobs.ts'
import { SafeError, safeMessage } from '../safe-error.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'
import type { Declaration, Scoped, Visibility } from '../visibility/visibility.ts'
import { checkTarget, createRclone, inSafe } from './rclone.ts'

/** The backup password's secret (OPS-15, OPS-16), owned by the Almirah. */
export const PASSWORD = 'backup-password'
/** Each target's rclone configuration is the secret named this and its id (ADR 0007). */
const CONFIG = 'backup-target:'
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** How many damaged files the weekly check tries to repair from each target in one pass (OPS-22): the rest wait a week, or their next read. */
const REPAIRS_PER_CHECK = 20
/** The kinds of backup work, each with its own failure record (OPS-23). */
type Work = 'copy' | 'snapshot' | 'prune' | 'check'

export type BackupTables = Pick<Database, 'backup_target' | 'almirah'>

export const backupTables: Record<string, Declaration> = {
  backup_target: { owner: null, internalUse: 'the backup jobs copy to every target and record how each went', example: { name: 'Made-up USB disk', folder: 'almirah', added_at: 0 } },
}

/** Where backups stand (APP-26): set up, put off by a Full Member, or not yet chosen. */
export type BackupState = 'ready' | 'later' | 'none'

/** Whether the backup password is set (OPS-16): a secret's name, never its value. */
export const backupPasswordSet = async (secrets: Secrets) => (await secrets.names(ALMIRAH)).includes(PASSWORD)

/** Where backups stand, as a Full Member reads it through their scope (APP-26): Manage → Backups and the Get started card agree. */
export async function backupStateOf(scoped: Pick<Scoped<BackupTables>, 'selectFrom'>, passwordSet: boolean): Promise<BackupState> {
  const target = await scoped.selectFrom('backup_target').select('id').executeTakeFirst()
  if (target && passwordSet) return 'ready'
  const almirah = await scoped.selectFrom('almirah').select('backups_later').executeTakeFirst()
  return almirah?.backups_later ? 'later' : 'none'
}

/** Written last into a Snapshot's folder: without it the Snapshot is unfinished. */
const COMPLETE = 'complete'

/** The Snapshots on a target: every folder, and those finished, by name. */
export async function snapshotsOn(run: (args: string[], env: Record<string, string>) => Promise<Buffer>, env: Record<string, string>) {
  await run(['mkdir', inSafe('snapshots')], env)
  const folders: { Name: string }[] = JSON.parse((await run(['lsjson', '--dirs-only', '--no-mimetype', '--no-modtime', inSafe('snapshots')], env)).toString())
  const markers: { Path: string }[] = JSON.parse((await run(['lsjson', '-R', '--files-only', '--max-depth', '2', '--no-mimetype', '--no-modtime', '--include', `/*/${COMPLETE}`, inSafe('snapshots')], env)).toString())
  return { all: folders.map((folder) => folder.Name), complete: markers.map((marker) => marker.Path.split('/')[0]!) }
}

/** The Documents' content hashes a database file names. */
export function documentsIn(databaseFile: string): string[] {
  const sqlite = new SQLite(databaseFile, { readonly: true })
  try {
    return sqlite.prepare<[], { hash: string }>('select distinct hash from document').all().map((row) => row.hash)
  } finally {
    sqlite.close()
  }
}

/** A Document's file on disk and on every target: `documents/<first two hex>/<hash>`, as it is kept (ADR 0001). */
export const documentPath = (hash: string) => `${hash.slice(0, 2)}/${hash}`
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/**
 * The snapshots to keep, of those named (OPS-19): the newest of each of the last 7 days, 4 weeks and 12 months that
 * have one. A snapshot is named by when it was taken in the Almirah's time zone, `YYYY-MM-DDTHHmm`.
 */
export function snapshotsToKeep(names: string[]): Set<string> {
  const newestFirst = [...names].sort().reverse()
  const keep = new Set<string>()
  const newestOf = (periodOf: (day: string) => string, count: number) => {
    const seen = new Set<string>()
    for (const name of newestFirst) {
      const period = periodOf(name.slice(0, 10))
      if (seen.has(period)) continue
      if (seen.size === count) break
      seen.add(period)
      keep.add(name)
    }
  }
  // The Monday of a day's week, worked out on the calendar alone.
  const weekOf = (day: string) => {
    const date = new Date(`${day}T00:00:00Z`)
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
    return date.toISOString().slice(0, 10)
  }
  newestOf((day) => day, 7)
  newestOf(weekOf, 4)
  newestOf((day) => day.slice(0, 7), 12)
  return keep
}

export interface BackupsOptions {
  db: Db
  secrets: Secrets
  /** `DATA_DIR`: Documents are in `documents/`, and snapshots are written to `backup-staging/` before they are sent. */
  dataDir: string
  /** `KEYS_DIR`: like `dataDir`, never a local target's folder. */
  keysDir: string
  /** Sent inside every encrypted snapshot (OPS-18), so a restore needs only the backup password (ADR 0007). */
  masterKey?: Buffer
  /** The rclone binary (`RCLONE`, else `rclone`). */
  rclone?: string
  /** How long one rclone run may take before it is killed. */
  timeoutMs?: number
  /** The Almirah's time zone (OPS-6): snapshots are named by its days. */
  timeZone?: string
  now: () => number
  log: (line: string) => void
}

/**
 * Backups (OPS-14 to OPS-23): Documents and a Snapshot every 24 hours sent to every target through rclone crypt. The work runs
 * beside the job runner, never inside a job: a job only starts it, so a target that hangs holds up neither the runner nor
 * any other target. Each target does one piece of work at a time, and each rclone run is killed after `timeoutMs`.
 */
export function createBackups({ db, secrets, dataDir, keysDir, masterKey, rclone: bin = 'rclone', timeoutMs = 30 * MINUTE, timeZone = 'Asia/Kolkata', now, log }: BackupsOptions) {
  const rclone = createRclone({ bin, timeoutMs })
  const documentsDir = join(dataDir, 'documents')
  const staging = join(dataDir, 'backup-staging')
  // Each target's queue of work, and all work not yet finished.
  const lanes = new Map<string, { tail: Promise<void>; waiting: Set<string> }>()
  const pending = new Set<Promise<void>>()
  const stamp = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  const nameOf = (at: number) => {
    const part = Object.fromEntries(stamp.formatToParts(at).map((p) => [p.type, p.value]))
    return `${part.year}-${part.month}-${part.day}T${part.hour}${part.minute}${part.second}`
  }

  type Target = { id: string; name: string; folder: string }
  const targets = (): Promise<Target[]> => db.selectFrom('backup_target').select(['id', 'name', 'folder']).orderBy('added_at').execute()

  /** The rclone environment of a target, or undefined while the backup password is not set. */
  const envOf = async (target: Target) => {
    const [password, config] = await Promise.all([secrets.get(PASSWORD, ALMIRAH), secrets.get(`${CONFIG}${target.id}`, ALMIRAH)])
    if (!password || config === undefined) return undefined
    // Checked again at each use: a configuration kept before a check existed is never handed to rclone.
    const checked = checkTarget(config, target.folder, { dataDir, keysDir })
    if ('error' in checked) throw new SafeError(`This target's configuration is refused: ${checked.error}`)
    return rclone.target(checked.config, target.folder, password)
  }

  /**
   * Queues `work` on each target, in the background. A target does one piece of work at a time, and holds at most one
   * waiting piece of each kind: so a target that hangs delays only itself, by at most `timeoutMs` a run, and its queue
   * never grows. A failure is recorded against that kind of work alone, and cleared only when the same kind next reaches
   * the target: `work` resolves to undefined when it had nothing to do there. One lasting a day is shown to every Full
   * Member (OPS-23).
   */
  const forEachTarget = async (kind: Work, work: (target: Target, env: Record<string, string>) => Promise<Partial<Database['backup_target']> | undefined>) => {
    const failing = `${kind}_failing_since` as const
    const queued: Promise<void>[] = []
    for (const target of await targets()) {
      const lane = lanes.get(target.id) ?? { tail: Promise.resolve(), waiting: new Set<string>() }
      lanes.set(target.id, lane)
      if (lane.waiting.has(kind)) continue
      lane.waiting.add(kind)
      const done: Promise<void> = lane.tail.then(async () => {
        lane.waiting.delete(kind)
        try {
          const env = await envOf(target)
          if (!env) throw new SafeError('This target cannot be used before the backup password is set.')
          const patch = await work(target, env)
          if (patch) await db.updateTable('backup_target').set({ ...patch, [failing]: null }).where('id', '=', target.id).execute()
        } catch (e) {
          log(`Backing up to "${target.name}" failed (${kind}): ${safeMessage(e)}`)
          await db.updateTable('backup_target').set({ [failing]: sql`coalesce(${sql.ref(failing)}, ${now()})` }).where('id', '=', target.id).execute()
        }
      })
        .catch((e: unknown) => log(`Backing up could not record its outcome: ${safeMessage(e)}`))
        .then(() => void pending.delete(done))
      lane.tail = done
      pending.add(done)
      queued.push(done)
    }
    return queued
  }

  /** A Document's file as kept, if it is whole. */
  const local = (hash: string) => {
    try {
      const bytes = readFileSync(join(documentsDir, documentPath(hash)))
      return sha256(bytes) === hash ? bytes : undefined
    } catch {
      return undefined
    }
  }

  /** OPS-17: every Document's file not yet on a target, sent in one rclone run. Damaged files are never sent. */
  const copyDocuments = async (target: Target, env: Record<string, string>) => {
    const hashes = (await db.selectFrom('document').select('hash').distinct().execute()).map((row) => row.hash)
    return (await send(target, env, hashes)).sent ? {} : undefined
  }

  /** Sends those of `hashes` the target lacks and whose file on disk is whole. Returns how many it sent, and the hashes it could not. */
  const send = async (target: Target, env: Record<string, string>, hashes: string[]) => {
    const copied = new Set((await db.selectFrom('document_copy').select('hash').where('target_id', '=', target.id).execute()).map((row) => row.hash))
    const unsent = [...new Set(hashes)].filter((hash) => !copied.has(hash))
    const whole = unsent.filter((hash) => local(hash))
    const lacking = unsent.filter((hash) => !whole.includes(hash))
    if (!whole.length) return { sent: 0, lacking }
    await rclone.run(['copy', '--files-from-raw', '-', documentsDir, inSafe('documents')], env, whole.map(documentPath).join('\n'))
    const at = now()
    for (const hash of whole) await db.insertInto('document_copy').values({ id: newId(), target_id: target.id, hash, copied_at: at }).onConflict((c) => c.doNothing()).execute()
    // Whichever work sent them, a copy job or a Snapshot (OPS-35).
    await db.updateTable('backup_target').set({ last_copy_at: at }).where('id', '=', target.id).execute()
    return { sent: whole.length, lacking }
  }

  /**
   * OPS-21: a Document's file fetched from the first target that has it whole, put back on disk, and returned.
   * Undefined when no target has it. It waits for no other backup work.
   */
  const fetch = async (hash: string): Promise<Buffer | undefined> => {
    if (!/^[0-9a-f]{64}$/.test(hash)) return undefined
    for (const target of await targets()) {
      const env = await envOf(target).catch(() => undefined)
      const bytes = env && (await fetchFrom(target, env, hash))
      if (bytes) return bytes
    }
    return undefined
  }

  /** A Document's file from one target, verified against its hash and put back on disk; undefined if it has none whole. */
  const fetchFrom = async (target: Target, env: Record<string, string>, hash: string) => {
    const bytes = await rclone.run(['cat', inSafe(`documents/${documentPath(hash)}`)], env).catch(() => undefined)
    if (!bytes || sha256(bytes) !== hash) return undefined
    const path = join(documentsDir, documentPath(hash))
    mkdirSync(join(documentsDir, hash.slice(0, 2)), { recursive: true })
    const aside = `${path}.${newId()}.part`
    writeFileSync(aside, bytes, { flag: 'wx' })
    renameSync(aside, path)
    log(`A Document's file was damaged or missing, and was restored from "${target.name}".`)
    return bytes
  }

  return {
    fetch,
    /** A pasted target, checked as `checkTarget` does, for this server's data and keys folders. */
    checkTarget: (config: string, folder: string) => checkTarget(config, folder, { dataDir, keysDir }),
    /** Server bookkeeping, never an answer: whether a Source may be connected yet (APP-26). */
    async state(): Promise<BackupState> {
      const target = await db.selectFrom('backup_target').select('id').executeTakeFirst()
      if (target && (await secrets.names(ALMIRAH)).includes(PASSWORD)) return 'ready'
      const almirah = await db.selectFrom('almirah').select('backups_later').executeTakeFirst()
      return almirah?.backups_later ? 'later' : 'none'
    },

    /** Starts sending new Documents to every target (OPS-17). */
    copyDocuments: () => forEachTarget('copy', copyDocuments),

    /**
     * Starts a snapshot (OPS-18): the database copied with `VACUUM INTO`, consistent while the server runs, and the master
     * key beside it, both inside the crypt remote. Old snapshots are then pruned (OPS-19). New Documents go first, so the
     * snapshot never names a file the target lacks.
     */
    async snapshot() {
      if (!masterKey) throw new Error('Snapshots need the master key.')
      // Unique to this run, so two runs never write into one folder; still sorted by when it was taken.
      const name = `${nameOf(now())}-${newId().slice(-8)}`
      mkdirSync(staging, { recursive: true })
      const file = join(staging, `${newId()}.db`)
      await sql`vacuum into ${file}`.execute(db)
      // The Documents this copy of the database names, whatever the live one says by the time it is sent.
      const needed = documentsIn(file)
      const started = await forEachTarget('snapshot', async (target, env) => {
        const { lacking } = await send(target, env, needed)
        if (lacking.length) throw new SafeError(`${lacking.length} Documents this Snapshot names are neither whole on disk nor on the target, so it is not sent.`)
        await rclone.run(['rcat', inSafe(`snapshots/${name}/master.key`)], env, masterKey)
        await rclone.run(['copyto', file, inSafe(`snapshots/${name}/almirah.db`)], env)
        // Last: only a Snapshot with its marker is restored from or counted for keeping (review finding 5).
        await rclone.run(['rcat', inSafe(`snapshots/${name}/${COMPLETE}`)], env, name)
        // Restorable from here on: recorded now, whatever the pruning below does (OPS-35).
        return { last_snapshot_at: now() }
      })
      Promise.allSettled(started).then(() => rmSync(file, { force: true })).catch(() => {})
      // OPS-19, queued behind the Snapshot on each target, with a failure of its own.
      const pruning = await forEachTarget('prune', async (_target, env) => {
        const { complete, all } = await snapshotsOn(rclone.run, env)
        const keep = snapshotsToKeep(complete)
        // An unfinished one is from a run that stopped: this target runs one piece of work at a time.
        for (const old of all) if (!keep.has(old)) await rclone.run(['purge', inSafe(`snapshots/${old}`)], env)
        return {}
      })
      return [...started, ...pruning]
    },

    /**
     * Starts the weekly check (OPS-22): every Document's file on disk against its hash, repaired from a target when it is
     * not whole, and its presence on each target. What a target lacks is sent again by the next copy, and counted for
     * Manage → Backups and the Full Members' notice until then.
     */
    async check() {
      return forEachTarget('check', async (target, env) => {
        const hashes = (await db.selectFrom('document').select('hash').distinct().execute()).map((row) => row.hash)
        // Repair in this target's own queue, so a target that hangs holds up only itself; a bounded number a pass.
        for (const hash of hashes.filter((h) => !local(h)).slice(0, REPAIRS_PER_CHECK)) await fetchFrom(target, env, hash)
        // Made first, so a target that has no Documents yet lists as empty; any other failure to list is a failure.
        await rclone.run(['mkdir', inSafe('documents')], env)
        const listed: { Name: string }[] = JSON.parse((await rclone.run(['lsjson', '-R', '--files-only', '--no-mimetype', '--no-modtime', inSafe('documents')], env)).toString())
        const there = new Set(listed.map((entry) => entry.Name))
        const missing = hashes.filter((hash) => !there.has(hash))
        if (missing.length) await db.deleteFrom('document_copy').where('target_id', '=', target.id).where('hash', 'in', missing).execute()
        return { checked_at: now(), missing: missing.length }
      })
    },

    /** Resolves once every piece of backup work started so far has finished. */
    async idle() {
      while (pending.size) await Promise.allSettled([...pending])
    },

    /** Since when any of a target's work has been failing, and whether for a day (OPS-23). */
    failing(target: Pick<Database['backup_target'], 'copy_failing_since' | 'snapshot_failing_since' | 'prune_failing_since' | 'check_failing_since'>) {
      const since = [target.copy_failing_since, target.snapshot_failing_since, target.prune_failing_since, target.check_failing_since].filter((at) => at !== null)
      const failingSince = since.length ? Math.min(...since) : null
      return { failingSince, failing: failingSince !== null && now() - failingSince >= DAY }
    },
  }
}

export type Backups = ReturnType<typeof createBackups>

/** The backup jobs (OPS-17 to OPS-22). Each only queues its work and returns at once (see `createBackups`). */
export async function scheduleBackups(jobs: Jobs, backups: Backups) {
  // Each resolves once its work is queued on every target, not once it is done.
  const queued = () => undefined
  jobs.define('backup-documents', () => backups.copyDocuments().then(queued))
  jobs.define('backup-snapshot', () => backups.snapshot().then(queued))
  jobs.define('backup-check', () => backups.check().then(queued))
  await jobs.every('backup-documents', 5 * MINUTE)
  await jobs.every('backup-snapshot', DAY)
  await jobs.every('backup-check', 7 * DAY)
}

/** A JSON body's fields, or undefined when it is not an object. */
const fieldsOf = (body: unknown): Record<string, unknown> | undefined => (typeof body === 'object' && body !== null ? { ...body } : undefined)

/** `/api/backups`: Manage → Backups (OPS-14 to OPS-16, APP-26). Only a Full Member manages backups (HH-29). */
export function backupsRoutes({ core, db, visibility, secrets, backups, timeZone }: { core: Core; db: Db; visibility: Visibility; secrets: Secrets; backups: Backups; timeZone: string }) {
  const passwordSet = () => backupPasswordSet(secrets)
  return (
    new Hono<SignedIn<BackupTables>>()
      .use(core.signedIn<BackupTables>('full'))
      // Each target and how it is doing. Never its configuration, nor the password (OPS-11).
      .get('/targets', async (c) => {
        const rows = await c.var.scoped.selectFrom('backup_target').selectAll().orderBy('added_at').execute()
        const targets = rows.map((row) => ({
          id: row.id,
          name: row.name,
          folder: row.folder,
          lastSnapshotAt: row.last_snapshot_at,
          lastCopyAt: row.last_copy_at,
          ...backups.failing(row),
          checkedAt: row.checked_at,
          missing: row.missing,
        }))
        // Where backups stand, from what this Viewer reads, so it always agrees with the list above.
        const isSet = await passwordSet()
        const state = await backupStateOf(c.var.scoped, isSet)
        return c.json({ state, passwordSet: isSet, targets, timeZone }, 200)
      })
      // APP-26: "later". Connecting a Source is allowed, and Home warns until backups are set up.
      .post('/later', async (c) => {
        await c.var.scoped.update('almirah', '1', { backups_later: 1 })
        return c.body(null, 204)
      })
      // OPS-16: set once, after the Member has said they saved it. The app showed it to them; nothing here returns it.
      .post(
        '/password',
        validator('json', (body: unknown, c) => {
          const sent = fieldsOf(body)
          const password = sent && typeof sent.password === 'string' ? sent.password : ''
          if (password.length < 12 || password.length > 200) return c.json({ error: 'The backup password must be 12 to 200 characters long.' }, 400)
          if (sent?.saved !== true) return c.json({ error: 'Save the backup password somewhere safe first, and say so: without it no backup can be restored.' }, 400)
          return { password, saved: true }
        }),
        async (c) => {
          // Kept only if none is set, in one write: of two sent at once, the second is refused.
          if (!(await secrets.add(PASSWORD, ALMIRAH, c.req.valid('json').password))) return c.json({ error: 'The backup password is set already, and cannot be changed.' }, 409)
          return c.body(null, 204)
        },
      )
      // OPS-14: a target is one rclone remote, as `rclone config` writes it, and the folder on it to keep backups in.
      .post(
        '/targets',
        validator('json', (body: unknown, c) => {
          const sent = fieldsOf(body) ?? {}
          const name = typeof sent.name === 'string' ? sent.name.trim() : ''
          const folder = typeof sent.folder === 'string' ? sent.folder.trim() : ''
          const config = typeof sent.config === 'string' && sent.config.length <= 16_384 ? sent.config : ''
          if (!name || name.length > 100) return c.json({ error: 'Name the target, in up to 100 characters.' }, 400)
          if (!folder || folder.length > 500) return c.json({ error: 'Say which folder on the target to keep backups in.' }, 400)
          const checked = backups.checkTarget(config, folder)
          if ('error' in checked) return c.json({ error: checked.error }, 400)
          return { name, folder, config }
        }),
        async (c) => {
          if (!(await passwordSet())) return c.json({ error: 'Set the backup password first: everything sent to a target is encrypted with it.' }, 409)
          const { name, folder, config } = c.req.valid('json')
          const id = newId()
          await db.transaction().execute(async (trx) => {
            await visibility.writerIn<BackupTables>(c.var.viewer, trx).insert('backup_target', { id, name, folder, added_at: core.now() })
            await secrets.set(`${CONFIG}${id}`, ALMIRAH, config, trx)
          })
          return c.json({ id }, 201)
        },
      )
      // Final review, privacy 9: the last target goes only with "later" chosen in the same step (`?later=true`), or after
      // another is added: otherwise Sources would go on importing with nothing backed up.
      .delete(
        '/targets/:id',
        validator('query', (query: Record<string, string | string[]>) => ({ later: query.later === 'true' ? 'true' : 'false' })),
        async (c) => {
        const id = c.req.param('id')
        const later = c.req.valid('query').later === 'true'
        const refused = await db.transaction().execute(async (trx) => {
          const write = visibility.writerIn<BackupTables>(c.var.viewer, trx)
          const others = await write.selectFrom('backup_target').select('id').where('id', '!=', id).executeTakeFirst()
          const chosen = (await write.selectFrom('almirah').select('backups_later').executeTakeFirst())?.backups_later === 1
          const last = !others && (await write.selectFrom('backup_target').select('id').where('id', '=', id).executeTakeFirst()) !== undefined
          if (last && !chosen && !later) return true
          if (last && later) await write.update('almirah', '1', { backups_later: 1 })
          await write.delete('backup_target', id)
          await secrets.delete(`${CONFIG}${id}`, ALMIRAH, trx)
          return false
        })
        if (refused) return c.json({ error: 'This is the last backup target. Add another first, or remove it and choose to set up backups later.' }, 409)
        // One already gone is gone: a delete retried after a lost answer succeeds. Every Full Member sees every target.
        return c.body(null, 204)
        },
      )
      // "Back up now": a snapshot, with any new Documents, to every target. It runs in the background.
      .post('/run', async (c) => {
        if ((await backups.state()) !== 'ready') return c.json({ error: 'Add a backup target first.' }, 409)
        // Queued, not waited for.
        await backups.snapshot().then(() => undefined)
        return c.body(null, 202)
      })
  )
}
