import { sql, type Kysely } from 'kysely'

// ASK-24: what the cloud models cost this Almirah, per job and calendar month (in its time zone), in millionths of a US
// dollar, priced from each call's reported usage. Kept, so the count survives a restart. The cap is `meta.spend-cap-micros`.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table model_usage (
    id text not null primary key,
    job text not null,
    month text not null,
    calls integer not null default 0,
    input_tokens integer not null default 0,
    output_tokens integer not null default 0,
    cost_micros integer not null default 0
  )`.execute(db)
  await sql`create index model_usage_by_month on model_usage (month)`.execute(db)
  // ASK-23: a model a Full Member chose for a job, waiting on its eval before it takes effect: one at a time per job (`id`).
  // `run` tells one try from the next, so a cancelled or replaced eval cannot write its score. `state` running, scored or
  // failed; `message` says a failure plainly.
  await sql`create table model_trial (
    id text not null primary key,
    run text not null,
    model text not null,
    local_only integer not null check (local_only in (0, 1)),
    fallback text,
    state text not null check (state in ('running', 'scored', 'failed')),
    passed integer,
    total integer,
    cost_micros integer not null default 0,
    message text,
    started_at integer not null
  )`.execute(db)
}
