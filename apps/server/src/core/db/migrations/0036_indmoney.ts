import { sql, type Kysely } from 'kysely'

// The INDmoney Aggregator (HLD-23, HLD-27): each Member's own connection and its state, held for them alone. The tokens
// are secrets (`indmoney-refresh-token`, owned by the Person; the Almirah's registered client, `indmoney-client`). The
// issuer, token endpoint and client a connection was made with are kept with it and used at every refresh, never
// discovered again (#59 review finding 4).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table indmoney_connection (
    id text not null primary key,
    person_id text not null references person (id),
    status text not null check (status in ('connected', 'rejected', 'disconnected')),
    connected_at integer not null,
    checked_at integer,
    rejected_at integer,
    issuer text not null,
    token_endpoint text not null,
    client_id text not null
  )`.execute(db)
  await sql`create index indmoney_connection_person on indmoney_connection (person_id)`.execute(db)
}
