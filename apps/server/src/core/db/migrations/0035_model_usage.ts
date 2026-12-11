import { sql, type Kysely } from 'kysely'

// ASK-24: what the cloud models cost this Almirah, per job and day (in its time zone), in millionths of a US dollar, priced
// from each call's reported usage. Kept, so the count survives a restart. The cap is `meta.spend-cap-micros`.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create table model_usage (
    id text not null primary key,
    job text not null,
    day text not null,
    month text not null,
    calls integer not null default 0,
    input_tokens integer not null default 0,
    output_tokens integer not null default 0,
    cost_micros integer not null default 0 check (cost_micros >= 0)
  )`.execute(db)
  await sql`create index model_usage_by_month on model_usage (month)`.execute(db)
  // A cloud call admitted under the cap and not yet counted, at its worst case (review finding 3): written in the same
  // transaction that admits it, replaced by what it cost in the one that counts it. One left by a stop or a failed write
  // stays counted at its worst case, in the month it was made in.
  await sql`create table model_hold (
    id text not null primary key,
    job text not null,
    model text not null,
    day text not null,
    month text not null,
    worst_micros integer not null check (worst_micros >= 0),
    held_at integer not null
  )`.execute(db)
  await sql`create index model_hold_by_month on model_hold (month)`.execute(db)
  // ASK-23: a model a Full Member chose for a job, waiting on its eval before it takes effect: one at a time per job (`id`).
  // `run` tells one try from the next; `against` is the setting it was started against, as JSON: it expires when that
  // changes, or after a day. `results`: for each model tried, as JSON, its own score, whether it answered, and its cost.
  // `allowance_micros`: the most it may spend. `attempted`: it has started once, so a second start means it was cut off.
  await sql`create table model_trial (
    id text not null primary key,
    run text not null,
    model text not null,
    local_only integer not null check (local_only in (0, 1)),
    fallback text,
    against text not null,
    state text not null check (state in ('running', 'scored', 'failed')),
    results text not null default '[]',
    allowance_micros integer not null,
    cost_micros integer not null default 0,
    attempted integer not null default 0 check (attempted in (0, 1)),
    message text,
    started_at integer not null
  )`.execute(db)
}
