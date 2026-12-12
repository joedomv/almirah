import { sql, type Kysely } from 'kysely'

// The job runner's own tables (OPS-31 to OPS-33; ADR 0001's fallback to `@boringnode/queue`).
// Times are epoch milliseconds. A job that finished is deleted; one that failed for good stays, for Status.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table job (
    id text not null primary key,
    name text not null,
    payload text not null,
    run_at integer not null,
    attempts integer not null default 0,
    -- A running job belongs to the runner that claimed it until then; after, another may take it over (a crash).
    lease_until integer,
    status text not null default 'pending' check (status in ('pending', 'running', 'failed')),
    error text
  )`.execute(db)
  await sql`create index job_due_idx on job (status, run_at)`.execute(db)
  // One row per schedule, named by its job.
  await sql`create table job_schedule (
    id text not null primary key,
    every_ms integer not null,
    next_run_at integer not null
  )`.execute(db)
}
