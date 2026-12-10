import { sql, type Kysely } from 'kysely'

// Backups (OPS-14 to OPS-23, ADR 0001). Times are epoch milliseconds. Each target's rclone configuration and the backup
// password are secrets (`backup-target:<id>`, `backup-password`), never columns (ADR 0007).
export async function up(db: Kysely<unknown>): Promise<void> {
  // APP-26: a Full Member chose "later" over setting up backups now. Home warns until a target and the password exist.
  await sql`alter table almirah add column backups_later integer not null default 0 check (backups_later in (0, 1))`.execute(db)
  // `folder` is the path on the remote, under which rclone crypt keeps everything. Each `*_failing_since`: when the first
  // failure of that work since it last reached the target happened, null while it works (OPS-23). `missing`: Documents the
  // weekly check found absent from it (OPS-22), as of `checked_at`.
  await sql`create table backup_target (
    id text not null primary key,
    name text not null,
    folder text not null,
    added_at integer not null,
    last_snapshot_at integer,
    last_copy_at integer,
    copy_failing_since integer,
    snapshot_failing_since integer,
    check_failing_since integer,
    checked_at integer,
    missing integer
  )`.execute(db)
  // A Document's file sent to a target, by its content hash (OPS-17): files are kept once per hash, whoever owns them.
  await sql`create table document_copy (
    id text not null primary key,
    target_id text not null references backup_target (id) on delete cascade,
    hash text not null,
    copied_at integer not null,
    unique (target_id, hash)
  )`.execute(db)
}
