import { sql, type Kysely } from 'kysely'

// The hourly job for mail no rule read (CAP-21 to CAP-25), and the model each AI job uses (ASK-20 to ASK-22).
export async function up(db: Kysely<unknown>): Promise<void> {
  // One per AI job, by its name (`parse-fallback`). No row: the job's default (ASK-25). `fallback` is a `provider:model`
  // tried when the first fails, null when falling back is off (ASK-22); a local-only job never calls a cloud one (ASK-21).
  await sql`create table ai_job (
    id text not null primary key,
    model text not null,
    local_only integer not null default 0 check (local_only in (0, 1)),
    fallback text
  )`.execute(db)
  // The verdict per sender and normalised subject (CAP-23). `limited_to` is '' for the Almirah's shared verdicts, which only
  // Full Members' mail and Members' overrides write; or the Person id of a Limited Member, for one learnt from their mail
  // alone, which no one is shown and only their mail uses (CAP-33, review finding 5). Every inbox looks up the shared ones.
  // `extracted`: how many times a model read a body under it; 5 means "needs a rule" (CAP-24).
  await sql`create table subject_verdict (
    id text not null primary key,
    sender text not null,
    subject text not null,
    verdict text not null check (verdict in ('read', 'ignore')),
    decided_by text not null check (decided_by in ('rule', 'keyword', 'model', 'member')),
    extracted integer not null default 0,
    limited_to text not null default '',
    unique (sender, subject, limited_to)
  )`.execute(db)
  // Which Full Member's inbox had which shared subject: a Member is shown a subject's text only from their own (review finding 4).
  await sql`create table subject_seen (
    id text not null primary key,
    verdict_id text not null references subject_verdict (id) on delete cascade,
    person_id text references person (id),
    unique (verdict_id, person_id)
  )`.execute(db)
  // `included`: the message carried the Almirah/Include label, which overrides an "ignore" verdict (ADR 0013).
  // `verdict_id`: the verdict an ignored message was set aside by, so a Member's override brings it back. No foreign key:
  // the job writes a Capture as its Member, who may not see the Almirah's verdicts (a Limited Member).
  await sql`alter table capture add column included integer not null default 0 check (included in (0, 1))`.execute(db)
  await sql`alter table capture add column verdict_id text`.execute(db)
  // The hourly run reading it now, and until when: a run takes a Capture before asking a model about it, and places it only
  // while it still holds it, so two runs never read one Capture (review finding 11).
  await sql`alter table capture add column claim text`.execute(db)
  await sql`alter table capture add column claimed_until integer`.execute(db)
}
