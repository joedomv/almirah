import { sql, type Kysely } from 'kysely'

// APP-21: a Member's pinned Documents, which their devices keep for offline use. Held for that Member alone, and seen
// only while they see the Document; it goes with the Document.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table pinned_document (
    id text not null primary key,
    document_id text not null references document (id) on delete cascade,
    person_id text not null references person (id),
    unique (person_id, document_id)
  )`.execute(db)
}
