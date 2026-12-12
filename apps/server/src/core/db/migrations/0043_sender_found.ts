import { sql, type Kysely } from 'kysely'

// Health 8: the built-in senders a Full Member's own inbox has mail from (APP-28), worked out by a daily job and kept for
// that Member alone, so opening Manage → Sources asks Gmail nothing.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table sender_found (
    id text not null primary key,
    person_id text not null references person (id),
    address text not null,
    count integer not null,
    earliest integer not null,
    unique (person_id, address)
  )`.execute(db)
}
