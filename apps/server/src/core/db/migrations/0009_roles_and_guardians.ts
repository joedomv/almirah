import { sql, type Kysely } from 'kysely'

// Roles, Dependents and Guardians (HH-13 to HH-20), and leaving (HH-27).
export async function up(db: Kysely<unknown>): Promise<void> {
  // One row per Guardian of a Dependent or a Limited Member. Both columns are Persons.
  await sql`create table guardian (
    id text not null primary key,
    person_id text not null references person (id),
    guardian_id text not null references person (id),
    unique (person_id, guardian_id)
  )`.execute(db)
  await sql`create index guardian_guardian_idx on guardian (guardian_id)`.execute(db)
  // An invite says the role it makes, the Dependent it is bound to if any, and, for a Limited Member, their Guardians (a JSON list of Persons).
  await sql`alter table invite add column role text not null default 'full' check (role in ('full', 'limited'))`.execute(db)
  await sql`alter table invite add column person_id text references person (id)`.execute(db)
  await sql`alter table invite add column guardians text not null default '[]'`.execute(db)
  // Set when a Member deactivates their own login. Their Person stays.
  await sql`alter table member add column left_at text`.execute(db)
}
