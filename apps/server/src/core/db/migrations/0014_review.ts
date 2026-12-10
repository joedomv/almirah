import { sql, type Kysely } from 'kysely'

// Review items (APP-11 to APP-14): a Capture that needs a Member's decision, raised by the Area its kind names.
export async function up(db: Kysely<unknown>): Promise<void> {
  // `kind` starts with the Area's name, as a Capture's does (CAP-15), such as `finance.no-account`.
  // `person_id` is the Member it is meant for: they alone see it, and only while they see its Capture (APP-12).
  // A Private Capture deleted when its Member leaves takes its item with it (HH-28).
  await sql`create table review_item (
    id text not null primary key,
    capture_id text not null references capture (id) on delete cascade,
    person_id text references person (id),
    kind text not null
  )`.execute(db)
  await sql`create index review_item_capture_idx on review_item (capture_id)`.execute(db)
}
