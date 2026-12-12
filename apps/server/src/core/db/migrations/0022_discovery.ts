import { sql, type Kysely } from 'kysely'

// Sender discovery (CAP-26 to CAP-28): where each inbox's daily scan stands, each Member's dismissed senders, and their switch.
export async function up(db: Kysely<unknown>): Promise<void> {
  // The window being scanned, in epoch seconds (`after`, `before`), and the Gmail page to go on from; a new connection starts over.
  await sql`alter table gmail_connection add column discovery_after integer`.execute(db)
  await sql`alter table gmail_connection add column discovery_before integer`.execute(db)
  await sql`alter table gmail_connection add column discovery_page text`.execute(db)
  // A sender a Member answered Ignore (`until` null) or Ask later (`until` when it may be suggested again). Their own (CAP-28).
  await sql`create table dismissed_sender (
    id text not null primary key,
    person_id text not null references person (id),
    private integer not null default 1 check (private in (0, 1)),
    address text not null,
    until integer,
    unique (person_id, address)
  )`.execute(db)
  // Each Member's AI settings (ask.md: member_ai); today only whether discovery runs for them. No row: on.
  await sql`create table member_ai (
    id text not null primary key,
    person_id text not null unique references person (id),
    private integer not null default 1 check (private in (0, 1)),
    discovery integer not null default 1 check (discovery in (0, 1))
  )`.execute(db)
}
