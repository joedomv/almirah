import { sql, type Kysely } from 'kysely'

// OPS-19, OPS-23: removing old Snapshots is its own kind of backup work, with its own failure record, so a Snapshot that
// reached the target is recorded even when the pruning after it fails.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table backup_target add column prune_failing_since integer`.execute(db)
}
