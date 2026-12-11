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
}
