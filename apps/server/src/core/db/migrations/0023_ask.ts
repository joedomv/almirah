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
  // A question as the Member typed it, and the answer as the model wrote it, with stand-ins for names; never the tool
  // results (ASK-19). JSON: `links` shown with it; `used`, every record the answer was worked out from, by table, checked
  // again before it is shown or sent (review finding 3); `withheld`, the stand-ins and the records they stand for, so a
  // later question in this conversation sends the same ones. `as_visible`: a result left something out (ASK-10), said by
  // the server, never the model. `local`: the question may hold a secret, so this turn and every later one of its
  // conversation go to a local model only (ASK-16).
  await sql`create table message (
    id text not null primary key,
    conversation_id text not null references conversation (id) on delete cascade,
    question text not null,
    answer text not null,
    links text not null,
    used text not null,
    withheld text not null,
    as_visible integer not null default 0 check (as_visible in (0, 1)),
    local integer not null default 0 check (local in (0, 1)),
    asked_at integer not null
  )`.execute(db)
  await sql`create index message_by_conversation on message (conversation_id, asked_at)`.execute(db)
  // ASK-17: each Member's switch for Ask, beside discovery's (0022). No row, or 1: on.
  await sql`alter table member_ai add column ai integer not null default 1 check (ai in (0, 1))`.execute(db)
}
