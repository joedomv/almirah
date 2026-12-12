import { sql, type Kysely } from 'kysely'

// Sources and Captures (CAP-1 to CAP-14). Times are epoch milliseconds.
export async function up(db: Kysely<unknown>): Promise<void> {
  // One Gmail connection per Person whose inbox it is. The refresh token is a secret, never a column here (CAP-2).
  await sql`create table gmail_connection (
    id text not null primary key,
    person_id text not null unique references person (id),
    address text not null,
    status text not null check (status in ('connected', 'rejected', 'disconnected')),
    connected_at integer not null,
    rejected_at integer,
    last_fetched_at integer
  )`.execute(db)
  // One list for the Almirah (CAP-5): an address, or a domain matching every address at it.
  await sql`create table tracked_sender (
    id text not null primary key,
    address text not null unique,
    area text not null,
    added_by text references person (id),
    built_in integer not null default 0 check (built_in in (0, 1))
  )`.execute(db)
  // Each message handled, by its Message-ID header, so a second arrival is dropped (CAP-12).
  await sql`create table message_seen (
    id text not null primary key,
    person_id text not null references person (id),
    message_id text not null,
    outcome text not null check (outcome in ('processed', 'failed')),
    unique (person_id, message_id)
  )`.execute(db)
  // A Capture (CAP-17). It is Private to the inbox's Person until something routes it (ADR 0012).
  // A shared one can be handed to the Almirah when its Person leaves (HH-27), and is then never Private (HH-22).
  await sql`create table capture (
    id text not null primary key,
    kind text not null,
    person_id text references person (id),
    private integer not null default 1 check (private in (0, 1)),
    source text not null,
    raw_text text not null,
    fields text,
    produced_by text,
    status text not null default 'new' check (status in ('new', 'merged', 'review', 'ignored')),
    check (person_id is not null or private = 0)
  )`.execute(db)
  await sql`create index capture_person_idx on capture (person_id)`.execute(db)
}
