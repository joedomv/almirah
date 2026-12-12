import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import SQLite from 'better-sqlite3'
import { Kysely, SqliteDialect, type Generated } from 'kysely'
import { Migrator, type Migration } from 'kysely/migration'
import { migrations as coreMigrations } from './migrations/index.ts'

export interface Database {
  meta: { key: string; value: string }
  almirah: { id: number; name: string; home_currency: string; public_key: string; backups_later: Generated<number> }
  person: { id: string; name: string; date_of_birth: string | null; relationship: string | null }
  // The next four are better-auth's tables (ADR 0004), written here only by setup.
  member: {
    id: string
    name: string
    email: string
    emailVerified: number
    image: string | null
    createdAt: string
    updatedAt: string
    personId: string
    role: 'full' | 'limited'
    left_at?: string | null
  }
  session: { id: string; token: string; userId: string; userAgent?: string | null; expiresAt: string; createdAt: string; updatedAt: string }
  verification: { id: string; identifier: string; value: string; expiresAt: string; createdAt: string; updatedAt: string }
  credential: { id: string; accountId: string; providerId: string; userId: string; password: string | null; createdAt: string; updatedAt: string }
  totp: { id: string; userId: string; secret: string }
  passkey: { id: string; userId: string }
  secret: { owner: string; name: string; encrypted_value: Buffer }
  invite: {
    id: string
    token_hash: string
    created_by: string
    expires_at: string
    used_at: string | null
    role: 'full' | 'limited'
    person_id: string | null
    // A JSON list of Persons.
    guardians: string
  }
  guardian: { id: string; person_id: string; guardian_id: string }
  job: { id: string; name: string; payload: string; run_at: number; attempts: Generated<number>; lease_until: number | null; status: Generated<'pending' | 'running' | 'failed'>; error: string | null }
  job_schedule: { id: string; every_ms: number; next_run_at: number }
  gmail_connection: { id: string; person_id: string; address: string; status: 'connected' | 'rejected' | 'disconnected'; connected_at: number; rejected_at: number | null; last_fetched_at: number | null; discovery_after?: number | null; discovery_before?: number | null; discovery_page?: string | null; handled?: Generated<number>; history_failed?: Generated<number> }
  /** A sender a Member answered Ignore (until null) or Ask later (CAP-28). */
  dismissed_sender: { id: string; person_id: string; private: Generated<number>; address: string; until: number | null }
  /** A Member's AI settings: whether discovery runs for them (CAP-28), and whether Ask may send anything (ASK-17). */
  member_ai: { id: string; person_id: string; private: Generated<number>; discovery: Generated<number>; ai: Generated<number> }
  tracked_sender: { id: string; address: string; area: string; added_by: string | null; built_in: Generated<number> }
  message_seen: { id: string; person_id: string; message_id: string; outcome: 'processed' | 'failed' }
  capture: {
    id: string
    kind: string
    /** The inbox's Person; null once handed to the Almirah. */
    person_id: string | null
    private: Generated<number>
    source: string
    raw_text: string
    fields: string | null
    produced_by: string | null
    status: Generated<'new' | 'merged' | 'review' | 'ignored'>
    /** The Document it came from, if any. */
    document_id?: string | null
    /** It carried the Almirah/Include label, which overrides an "ignore" verdict (ADR 0013). */
    included?: Generated<number>
    /** The verdict it was set aside by, so a Member's override brings it back (CAP-21). */
    verdict_id?: string | null
    /** The hourly run reading it, and until when (review finding 11). */
    claim?: string | null
    claimed_until?: number | null
  }
  /** The verdict per sender and normalised subject (CAP-21, CAP-23, CAP-24). */
  subject_verdict: { id: string; sender: string; subject: string; verdict: 'read' | 'ignore'; decided_by: 'rule' | 'keyword' | 'model' | 'member'; extracted: Generated<number>; limited_to: Generated<string> }
  /** A Full Member's inbox had this shared subject (review finding 4). */
  subject_seen: { id: string; verdict_id: string; person_id: string | null }
  sender_found: { id: string; person_id: string; address: string; count: number; earliest: number }
  /** The model an AI job uses, by the job's name (ASK-20 to ASK-22). */
  ai_job: { id: string; model: string; local_only: number; fallback: string | null }
  model_trial: { id: string; run: string; model: string; local_only: number; fallback: string | null; against: string; state: string; results: Generated<string>; allowance_micros: number; cost_micros: Generated<number>; attempted: Generated<number>; message: string | null; started_at: number }
  model_usage: { id: string; job: string; day: string; month: string; calls: number; input_tokens: number; output_tokens: number; cost_micros: number }
  model_hold: { id: string; job: string; model: string; day: string; month: string; worst_micros: number; held_at: number }
  /** A Capture that needs a decision (APP-11), held for the Member it is meant for. */
  review_item: { id: string; capture_id: string; person_id: string | null; kind: string }
  /** A Member's own INDmoney connection (HLD-23, HLD-27); its tokens are secrets. */
  indmoney_connection: { id: string; person_id: string; status: 'connected' | 'rejected' | 'disconnected'; connected_at: number; checked_at: number | null; rejected_at: number | null; issuer: string; token_endpoint: string; client_id: string }
  document: { id: string; hash: string; type: string; name: string; owner_id: string | null; private: Generated<number>; source: 'upload' | 'gmail'; state: Generated<'open' | 'locked' | 'unreadable'>; added_at: number }
  /** Where backups go (OPS-14): an rclone remote, whose configuration is the secret `backup-target:<id>`. */
  backup_target: { id: string; name: string; folder: string; added_at: number; last_snapshot_at: number | null; last_copy_at: number | null; copy_failing_since: number | null; snapshot_failing_since: number | null; check_failing_since: number | null; prune_failing_since: number | null; checked_at: number | null; missing: number | null }
  /** A Document's file, by hash, already on a target (OPS-17). */
  document_copy: { id: string; target_id: string; hash: string; copied_at: number }
  /** A Member's conversation with Ask, held for them alone (ASK-18). */
  /** A Member's "Get started" card: dismissed or not, and the steps they skipped, as a JSON list (APP-25). */
  onboarding: { id: string; person_id: string; private: Generated<number>; dismissed: Generated<number>; skipped: Generated<string> }
  pinned_document: { id: string; document_id: string; person_id: string }
  conversation: { id: string; person_id: string; private: Generated<number>; title: string; created_at: number }
  /** One question and its answer, with its links and withheld names as JSON (ASK-19). */
  message: { id: string; conversation_id: string; question: string; answer: string; links: string; used: string; withheld: string; as_visible: Generated<number>; local: Generated<number>; asked_at: number }
}

export type Db = Kysely<Database>

export interface OpenOptions {
  /** The folder that holds `almirah.db` and `pre-upgrade/`. */
  dataDir: string
  /** The running server version, recorded in the database. */
  version: string
  migrations?: Record<string, Migration>
}

/**
 * Opens the database ready for use: refuses one written by a newer version (OPS-29),
 * snapshots it before running pending migrations (OPS-28), and records the version.
 */
export async function openDatabase(options: OpenOptions): Promise<Db> {
  const { dataDir, version, migrations = coreMigrations } = options
  mkdirSync(dataDir, { recursive: true })
  const sqlite = new SQLite(join(dataDir, 'almirah.db'))
  try {
    sqlite.pragma('journal_mode = WAL')
    sqlite.pragma('foreign_keys = ON')
    // What is deleted is overwritten in the live database, not left in its free pages (ASK-18). Snapshots made before keep it.
    sqlite.pragma('secure_delete = ON')

    const applied = appliedMigrations(sqlite)
    const unknown = applied.filter((name) => !(name in migrations))
    if (unknown.length > 0) {
      throw new Error(
        `This database was written by a newer version of Almirah (it has migration ${unknown[0]}, ` +
          `which version ${version} does not know). Start the newer version instead.`,
      )
    }

    const stored = storedVersion(sqlite)
    if (stored && isNewer(stored, version)) {
      throw new Error(`This database was last opened by Almirah ${stored}, newer than this version ${version}. Start the newer version instead.`)
    }

    const pending = Object.keys(migrations).filter((name) => !applied.includes(name))
    let snapshot: string | undefined
    // A database with no migrations applied is new and empty: nothing to snapshot.
    if (pending.length > 0 && applied.length > 0) {
      const dir = join(dataDir, 'pre-upgrade')
      mkdirSync(dir, { recursive: true })
      snapshot = join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.db`)
      sqlite.prepare('VACUUM INTO ?').run(snapshot)
    }

    const db = new Kysely<Database>({ dialect: new SqliteDialect({ database: sqlite }) })
    const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } })
    const { error, results } = await migrator.migrateToLatest()
    if (error) {
      const failed = results?.find((r) => r.status === 'Error')?.migrationName ?? 'a migration'
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Migration ${failed} failed: ${detail}. ` +
          (snapshot ? `To go back, restore the snapshot at ${snapshot}.` : 'The database was new, so there is no snapshot.'),
      )
    }

    await db
      .insertInto('meta')
      .values({ key: 'server_version', value: version })
      .onConflict((c) => c.column('key').doUpdateSet({ value: version }))
      .execute()
    return db
  } catch (e) {
    sqlite.close()
    throw e
  }
}

function appliedMigrations(sqlite: SQLite.Database): string[] {
  const table = sqlite.prepare("select 1 from sqlite_master where type = 'table' and name = 'kysely_migration'").get()
  if (!table) return []
  return sqlite.prepare<[], { name: string }>('select name from kysely_migration').all().map((row) => row.name)
}

function storedVersion(sqlite: SQLite.Database): string | undefined {
  const table = sqlite.prepare("select 1 from sqlite_master where type = 'table' and name = 'meta'").get()
  if (!table) return undefined
  return sqlite.prepare<[], { value: string }>("select value from meta where key = 'server_version'").get()?.value
}

/** Compares release versions such as `1.10.0` and `1.9.4` part by part, as numbers. */
function isNewer(a: string, b: string): boolean {
  const parts = (v: string) => v.split('.').map((part) => parseInt(part, 10) || 0)
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return false
}
