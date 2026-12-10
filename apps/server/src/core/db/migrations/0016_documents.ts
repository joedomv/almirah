import { sql, type Kysely } from 'kysely'

// Documents (CAP-29 to CAP-32, ADR 0008). The file itself is on disk, named by `hash` (ADR 0001). Times are epoch milliseconds.
export async function up(db: Kysely<unknown>): Promise<void> {
  // One per Owner and file: the same file kept again by its Owner is this record (CAP-32).
  // `state`: open; locked, a PDF none of its Owner's stored passwords opens yet (CAP-31); unreadable, a PDF that could not
  // be read within its memory and time limits (CAP-30).
  await sql`create table document (
    id text not null primary key,
    hash text not null,
    type text not null,
    name text not null,
    owner_id text references person (id),
    private integer not null default 1 check (private in (0, 1)),
    source text not null check (source in ('upload', 'gmail')),
    state text not null default 'open' check (state in ('open', 'locked', 'unreadable')),
    added_at integer not null,
    check (owner_id is not null or private = 0)
  )`.execute(db)
  await sql`create index document_owner_hash_idx on document (owner_id, hash)`.execute(db)
  // The Document a Capture came from, if any (CAP-17).
  await sql`alter table capture add column document_id text references document (id) on delete set null`.execute(db)
}
