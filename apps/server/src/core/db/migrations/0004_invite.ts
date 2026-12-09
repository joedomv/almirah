import { sql, type Kysely } from 'kysely'

// Invites (HH-14). Only the token's hash is kept, so a copy of the database cannot be used to join.
// A cancelled invite is deleted (HH-16); a used one keeps `used_at`.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table invite (
    id text not null primary key,
    token_hash text not null unique,
    created_by text not null references member (id),
    expires_at text not null,
    used_at text
  )`.execute(db)
}
