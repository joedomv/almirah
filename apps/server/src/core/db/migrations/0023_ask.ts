import { sql, type Kysely } from 'kysely'

// Ask (ASK-17 to ASK-19): each Member's conversations, Private to them, and their AI switch.
export async function up(db: Kysely<unknown>): Promise<void> {
  // A conversation and its messages belong to the Member who asked, held for them alone (ASK-18). `title` is the first question.
  await sql`create table conversation (
    id text not null primary key,
    person_id text not null references person (id),
    private integer not null default 1 check (private in (0, 1)),
    title text not null,
    created_at integer not null
  )`.execute(db)
  // A question and its answer, and the links shown with it (JSON); never the tool results (ASK-19). `withheld` (JSON) is the
  // handles that stood for names in what the model was sent, so a later question in this conversation sends the same ones.
  // `local`: the question may hold a secret, so this turn and every later one of its conversation go to a local model only.
  await sql`create table message (
    id text not null primary key,
    conversation_id text not null references conversation (id) on delete cascade,
    question text not null,
    answer text not null,
    links text not null,
    withheld text not null,
    local integer not null default 0 check (local in (0, 1)),
    asked_at integer not null
  )`.execute(db)
  await sql`create index message_by_conversation on message (conversation_id, asked_at)`.execute(db)
  // ASK-17: each Member's switch for Ask, beside discovery's (0022). No row, or 1: on.
  await sql`alter table member_ai add column ai integer not null default 1 check (ai in (0, 1))`.execute(db)
}
