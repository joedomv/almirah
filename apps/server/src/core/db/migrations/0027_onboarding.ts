import { sql, type Kysely } from 'kysely'

// The "Get started" card (APP-24, APP-25): what cannot be worked out from other records, a Member's choice to dismiss
// the card and the steps they skipped. Each step's own state is worked out on every read. Held for its Member alone.
// `handled`: how many messages a Gmail connection has handled, so loading history shows progress (APP-30).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table onboarding (
    id text not null primary key,
    person_id text not null unique references person (id),
    private integer not null default 1 check (private in (0, 1)),
    dismissed integer not null default 0 check (dismissed in (0, 1)),
    skipped text not null default '[]'
  )`.execute(db)
  await sql`alter table gmail_connection add column handled integer not null default 0`.execute(db)
}
