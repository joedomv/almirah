import { sql, type Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'
import { newId } from '../../../core/db/id.ts'
import { builtInCategories } from '../builtin-categories.ts'

// Finance's migrations. They share one number sequence with the core's (`core/db/migrations/`), because they run in name order.
const m0007: Migration = {
  // Accounts (TXN-1, TXN-2) and their Balance snapshots (TXN-23).
  up: async (db: Kysely<unknown>) => {
    // The kinds as they were when this migration shipped (TXN-2). A new kind is a new migration, never an edit here.
    const kinds = ['savings', 'credit_card', 'deposit', 'loan', 'overdraft_loan', 'wallet', 'investment', 'retirement', 'cash', 'other_asset']
    // `owner_id` null means the Almirah owns it, and such an Account is never Private (HH-22).
    await sql`create table account (
      id text not null primary key,
      name text not null,
      kind text not null check (kind in (${sql.join(kinds.map((kind) => sql.lit(kind)))})),
      institution text,
      currency text not null,
      owner_id text references person (id),
      private integer not null default 0 check (private in (0, 1)),
      in_totals integer not null default 1 check (in_totals in (0, 1)),
      check (owner_id is not null or private = 0)
    )`.execute(db)
    await sql`create table balance_snapshot (
      id text not null primary key,
      account_id text not null references account (id),
      on_date text not null,
      amount_minor integer not null,
      source text not null
    )`.execute(db)
    await sql`create index balance_snapshot_account_idx on balance_snapshot (account_id, on_date)`.execute(db)
  },
}

const m0012: Migration = {
  // Proposed Accounts (TXN-6 to TXN-8), identifiers (TXN-3), and Transactions with the Captures behind them (TXN-16).
  up: async (db: Kysely<unknown>) => {
    // A proposed Account is held for the Member whose inbox it came from, its Owner, and Private, until they confirm it (TXN-7).
    await sql`alter table account add column proposed_for text references person (id) check (proposed_for is null or (proposed_for = owner_id and private = 1))`.execute(db)
    // The kinds of identifier as this migration shipped them (TXN-3). `holder_id` names the Person who holds a card.
    await sql`create table account_identifier (
      id text not null primary key,
      account_id text not null references account (id),
      type text not null check (type in ('account', 'card', 'upi', 'tag')),
      value text not null,
      holder_id text references person (id)
    )`.execute(db)
    await sql`create index account_identifier_value_idx on account_identifier (type, value)`.execute(db)
    // The Payee and the Category (TXN-16) arrive as columns with their own tables (#50).
    await sql`create table "transaction" (
      id text not null primary key,
      account_id text not null references account (id),
      on_date text not null,
      at_time text,
      amount_minor integer not null,
      currency text not null,
      direction text not null check (direction in ('debit', 'credit')),
      description text,
      spender_id text references person (id),
      notes text,
      status text not null default 'provisional' check (status in ('provisional', 'confirmed')),
      original_amount_minor integer,
      original_currency text
    )`.execute(db)
    await sql`create index transaction_account_idx on "transaction" (account_id, on_date)`.execute(db)
    // Every Capture stays linked to its Transaction (TXN-15). A Private Capture deleted when its Member leaves takes its link with it (HH-28).
    await sql`create table transaction_capture (
      id text not null primary key,
      transaction_id text not null references "transaction" (id),
      capture_id text not null references capture (id) on delete cascade
    )`.execute(db)
    await sql`create index transaction_capture_capture_idx on transaction_capture (capture_id)`.execute(db)
  },
}

const m0013: Migration = {
  // Merging (TXN-10 to TXN-15): the reference a Transaction's first Capture carried, and which fields a Member set (TXN-14).
  up: async (db: Kysely<unknown>) => {
    await sql`alter table "transaction" add column reference text`.execute(db)
    // A JSON list of column names, such as ["spender_id","notes"]: a later Capture never changes these.
    await sql`alter table "transaction" add column member_set text not null default '[]'`.execute(db)
    // Transactions made before merging take the first reference their Captures carry, compared as `sameReference` writes it.
    await sql`update "transaction" set reference = (
      select upper(replace(replace(json_extract(capture.fields, '$.reference'), ' ', ''), '-', ''))
      from transaction_capture join capture on capture.id = transaction_capture.capture_id
      where transaction_capture.transaction_id = "transaction".id and json_extract(capture.fields, '$.reference') is not null
      order by transaction_capture.id limit 1
    )`.execute(db)
  },
}

const m0015: Migration = {
  // Review items (APP-11 to APP-14), after the core's `0014_review` made their table.
  up: async (db: Kysely<unknown>) => {
    // The Account a suspected duplicate is about (TXN-12): while it waits, its Capture is seen as that Account is (ADR 0003).
    await sql`create table capture_account (
      id text not null primary key,
      capture_id text not null unique references capture (id) on delete cascade,
      account_id text not null references account (id)
    )`.execute(db)
    // A Capture #41 left waiting in Review gets its item, for the Member whose inbox it came from. #41 sent to Review only
    // an alert whose amount or date was not read, one naming no account, and one naming two Accounts.
    const { rows } = await sql<{ id: string; person_id: string | null; unread: number; named: number }>`
      select id, person_id,
        json_extract(fields, '$.amountMinor') is null or json_extract(fields, '$.date') is null as unread,
        json_type(fields, '$.identifier') = 'object' as named
      from capture where status = 'review' and kind like 'finance.%' and fields is not null`.execute(db)
    for (const capture of rows) {
      const kind = capture.unread ? 'finance.unreadable' : capture.named ? 'finance.two-accounts' : 'finance.no-account'
      await sql`insert into review_item (id, capture_id, person_id, kind) values (${newId()}, ${capture.id}, ${capture.person_id}, ${kind})`.execute(db)
    }
  },
}

const m0017: Migration = {
  // Transfers between the Almirah's own Accounts (TXN-18 to TXN-20), and refunds (TXN-22).
  up: async (db: Kysely<unknown>) => {
    // The purchase a credit refunds, on the same Account. A purchase merged away leaves its refund a plain credit.
    await sql`alter table "transaction" add column refund_of text references "transaction" (id) on delete set null`.execute(db)
    // A Transaction is one side of one Transfer at most. A side that goes (merged away, or deleted when its Member leaves) takes the Transfer with it.
    await sql`create table transfer (
      id text not null primary key,
      debit_id text not null unique references "transaction" (id) on delete cascade,
      credit_id text not null unique references "transaction" (id) on delete cascade,
      linked_by text not null check (linked_by in ('rule', 'member'))
    )`.execute(db)
  },
}

const m0018: Migration = {
  // A Transfer into an investment or loan Account is one-sided until a real credit arrives (TXN-18, TXN-19): it names the
  // Account it goes into. #44's first build made a credit there from no alert; those credits go.
  up: async (db: Kysely<unknown>) => {
    // A credit side that goes (its Member left) leaves a one-sided Transfer into its Account.
    await sql`create table transfer_new (
      id text not null primary key,
      debit_id text not null unique references "transaction" (id) on delete cascade,
      credit_id text unique references "transaction" (id) on delete set null,
      to_account_id text not null references account (id),
      linked_by text not null check (linked_by in ('rule', 'member'))
    )`.execute(db)
    // A credit with no Capture behind it was made for its Transfer.
    const made = sql`not exists (select 1 from transaction_capture where transaction_capture.transaction_id = transfer.credit_id)`
    await sql`insert into transfer_new (id, debit_id, credit_id, to_account_id, linked_by)
      select transfer.id, debit_id, case when ${made} then null else credit_id end, "transaction".account_id, linked_by
      from transfer join "transaction" on "transaction".id = transfer.credit_id`.execute(db)
    const gone = await sql<{ id: string }>`select credit_id as id from transfer where ${made}`.execute(db)
    await sql`drop table transfer`.execute(db)
    await sql`alter table transfer_new rename to transfer`.execute(db)
    for (const { id } of gone.rows) await sql`delete from "transaction" where id = ${id}`.execute(db)
  },
}

const m0021: Migration = {
  // Payees and Categories (CAT-1 to CAT-11), with the built-in Category list as it ships.
  up: async (db: Kysely<unknown>) => {
    // One two-level list (CAT-5): a group has no parent. `builtin` is the key of a shipped Category, which code names it by.
    await sql`create table category (
      id text not null primary key,
      name text not null,
      parent_id text references category (id),
      kind text not null check (kind in ('expense', 'income')),
      builtin text unique
    )`.execute(db)
    // CAT-1, CAT-3, CAT-7: `category_id` is the rule a Member set; `suggested_id` the model's Category (CAT-8). A Payee is on
    // one side: the Almirah's shared Payees (no Owner, not Private), or a Person's Private ones, for their Private Accounts'
    // Transactions. `kind` is `unknown` while the evidence cannot say person or business (CAT-3). `held_for` is
    // the Member whose Transaction made it: while no Transaction names it, they alone see it.
    await sql`create table payee (
      id text not null primary key,
      name text not null,
      kind text not null check (kind in ('person', 'business', 'unknown')),
      category_id text references category (id),
      suggested_id text references category (id),
      named_by text not null check (named_by in ('code', 'model', 'member')),
      held_for text references person (id),
      owner_id text references person (id),
      private integer not null default 0 check (private in (0, 1)),
      check (owner_id is not null or private = 0)
    )`.execute(db)
    // CAT-2: a raw name as an alert wrote it (upper case, spaces collapsed), and the Payee it is. `waiting` is set while the
    // Categorise job's model is to be asked about a raw name code could not place: `any` model, or a `local` one only, for a
    // name that could be a person's (review finding 2).
    await sql`create table payee_alias (
      id text not null primary key,
      raw text not null,
      payee_id text not null references payee (id) on delete cascade,
      decided_by text not null check (decided_by in ('code', 'model', 'member')),
      waiting text check (waiting in ('any', 'local'))
    )`.execute(db)
    await sql`create index payee_alias_raw_idx on payee_alias (raw)`.execute(db)
    await sql`alter table "transaction" add column payee_id text references payee (id)`.execute(db)
    // The alias it was named by: an alias is seen only through the Transactions that carry its raw name.
    await sql`alter table "transaction" add column alias_id text references payee_alias (id) on delete set null`.execute(db)
    await sql`alter table "transaction" add column category_id text references category (id)`.execute(db)
    // CAT-8: 1 while the Category is the model's suggestion.
    await sql`alter table "transaction" add column category_suggested integer not null default 0 check (category_suggested in (0, 1))`.execute(db)
    await sql`create index transaction_payee_idx on "transaction" (payee_id)`.execute(db)
    // CAT-11: a Category deleted hands everything that named it to its parent, or to none (Uncategorised), whoever can see it.
    await sql`create trigger category_deleted before delete on category begin
      update "transaction" set category_id = old.parent_id where category_id = old.id;
      update payee set category_id = old.parent_id where category_id = old.id;
      update payee set suggested_id = old.parent_id where suggested_id = old.id;
    end`.execute(db)
    // CAT-10: a suggestion that stops being one (a Member chose, a rule came) answers its Review items, whoever they are held
    // for (review finding 11).
    await sql`create trigger suggestion_answered after update of category_suggested on "transaction"
      when old.category_suggested = 1 and new.category_suggested = 0 begin
      delete from review_item where kind = 'finance.category' and capture_id in (select capture_id from transaction_capture where transaction_id = new.id);
      update capture set status = 'merged' where status = 'review'
        and id in (select capture_id from transaction_capture where transaction_id = new.id)
        and not exists (select 1 from review_item where review_item.capture_id = capture.id);
    end`.execute(db)
    // CAT-6: a Transfer has no Category, on either side, whoever links it or can see it (review finding 5).
    await sql`create trigger transfer_uncategorised after insert on transfer begin
      update "transaction" set category_id = null, category_suggested = 0 where id in (new.debit_id, new.credit_id);
    end`.execute(db)
    await sql`create trigger transfer_credit_uncategorised after update of credit_id on transfer when new.credit_id is not null begin
      update "transaction" set category_id = null, category_suggested = 0 where id = new.credit_id;
    end`.execute(db)
    await sql`create trigger transfer_keeps_no_category after update of category_id on "transaction"
      when new.category_id is not null and exists (select 1 from transfer where transfer.debit_id = new.id or transfer.credit_id = new.id) begin
      update "transaction" set category_id = null, category_suggested = 0 where id = new.id;
    end`.execute(db)
    for (const group of builtInCategories) {
      const groupId = newId()
      await sql`insert into category (id, name, parent_id, kind, builtin) values (${groupId}, ${group.name}, null, ${group.kind}, ${group.key})`.execute(db)
      for (const [key, name] of Object.entries(group.categories)) {
        await sql`insert into category (id, name, parent_id, kind, builtin) values (${newId()}, ${name}, ${groupId}, ${group.kind}, ${key})`.execute(db)
      }
    }
  },
}

const m0024: Migration = {
  // Bills and their Cycles (CAT-16 to CAT-29). A Bill is about one Account, the one it is paid from or, for a credit card or a
  // loan, the Account it pays (CAT-20, CAT-29), and is seen exactly as that Account is.
  up: async (db: Kysely<unknown>) => {
    // `kind`: a Payee's Bill, an Account's own (card, loan), or an Overdraft loan's interest. `every`: the schedule (CAT-16),
    // `days` with `every_days` for a custom interval. `first_due`: the due date a suggestion carries (CAT-17). `rate_bp`: an
    // Overdraft loan's yearly rate in basis points (CAT-29). A dismissed suggestion stays, so it is not made again (CAT-19).
    await sql`create table bill (
      id text not null primary key,
      account_id text not null references account (id) on delete cascade,
      kind text not null check (kind in ('payee', 'card', 'loan', 'interest')),
      name text not null,
      payee_id text references payee (id) on delete set null,
      instruction text,
      every text not null check (every in ('month', 'quarter', 'year', 'days')),
      every_days integer check (every_days is null or every_days > 0),
      expected_minor integer not null check (expected_minor >= 0),
      fixed integer not null default 0 check (fixed in (0, 1)),
      status text not null check (status in ('suggested', 'confirmed', 'paused', 'dismissed')),
      first_due text,
      rate_bp integer check (rate_bp is null or rate_bp >= 0),
      check (every <> 'days' or every_days is not null)
    )`.execute(db)
    await sql`create index bill_account_idx on bill (account_id)`.execute(db)
    // CAT-22: upcoming, due and overdue are worked out from the due date and today (CAT-25); only paid and skipped are kept.
    // `scheduled_on`: the day the Bill's schedule gives it, from the Bill's first due date; `due_on` differs once a notice moves it (CAT-23).
    // `set_by`: a Member's choice is never changed by code (CAT-26).
    await sql`create table cycle (
      id text not null primary key,
      bill_id text not null references bill (id) on delete cascade,
      due_on text not null,
      scheduled_on text not null,
      expected_minor integer not null check (expected_minor >= 0),
      status text not null check (status in ('open', 'paid', 'skipped')),
      transaction_id text references "transaction" (id) on delete set null,
      set_by text not null default 'code' check (set_by in ('code', 'member')),
      unique (bill_id, scheduled_on)
    )`.execute(db)
    await sql`create index cycle_transaction_idx on cycle (transaction_id)`.execute(db)
  },
}

const m0032: Migration = {
  // TXN-32, TXN-36, TXN-38: an Overdraft loan's limit on a day, from its statement or a Member: the principal outstanding,
  // the surplus parked in it, its yearly rate, and the month's interest and interest saved, where the statement states them.
  // A Member's limit names the value it was entered with (`snapshot_id`), so it moves and goes with it (review finding 13).
  up: async (db: Kysely<unknown>) => {
    await sql`create table account_limit (
      id text not null primary key,
      account_id text not null references account (id) on delete cascade,
      on_date text not null,
      limit_minor integer not null,
      surplus_minor integer,
      rate_bp integer,
      interest_minor integer,
      interest_saved_minor integer,
      source text not null check (source in ('statement', 'member')),
      snapshot_id text references balance_snapshot (id) on delete cascade
    )`.execute(db)
    await sql`create index account_limit_account_idx on account_limit (account_id, on_date)`.execute(db)
  },
}

const m0031: Migration = {
  // TXN-25, TXN-24: each bank or card statement loaded, by its Document's Capture: its rule, Account, period, balances, and
  // the gap its closing balance left (null until worked out).
  up: async (db: Kysely<unknown>) => {
    await sql`create table statement (
      id text not null primary key,
      capture_id text not null unique references capture (id) on delete cascade,
      rule text not null,
      account_id text references account (id) on delete set null,
      from_date text not null,
      to_date text not null,
      opening_minor integer not null,
      closing_minor integer not null,
      gap_minor integer
    )`.execute(db)
    await sql`create index statement_account_idx on statement (account_id)`.execute(db)
    // TXN-25: a Document Owner's say that a reader's statements of theirs go on this Account by themselves, though others see it.
    await sql`create table statement_always (
      id text not null primary key,
      account_id text not null references account (id) on delete cascade,
      person_id text not null references person (id) on delete cascade,
      reader text not null,
      unique (account_id, person_id, reader)
    )`.execute(db)
  },
}

const m0030: Migration = {
  // Instruments and Holdings (HLD-1, HLD-2), and the identifiers a depository CAS routes by: a demat account's BO ID and a
  // mutual fund folio's number (HLD-3).
  up: async (db: Kysely<unknown>) => {
    // SQLite cannot change a check, so the identifiers' table is made again with the new kinds, as they are now (TXN-3).
    await sql`create table account_identifier_new (
      id text not null primary key,
      account_id text not null references account (id),
      type text not null check (type in ('account', 'card', 'upi', 'tag', 'demat', 'folio')),
      value text not null,
      holder_id text references person (id)
    )`.execute(db)
    await sql`insert into account_identifier_new (id, account_id, type, value, holder_id) select id, account_id, type, value, holder_id from account_identifier`.execute(db)
    await sql`drop table account_identifier`.execute(db)
    await sql`alter table account_identifier_new rename to account_identifier`.execute(db)
    await sql`create index account_identifier_value_idx on account_identifier (type, value)`.execute(db)
    // HLD-1: one per ISIN, or a ticker on an exchange where there is none.
    await sql`create table instrument (
      id text not null primary key,
      isin text unique,
      ticker text,
      exchange text,
      name text not null,
      asset_class text not null check (asset_class in ('equity', 'mutual_fund', 'bond', 'other')),
      currency text not null,
      check (isin is not null or (ticker is not null and exchange is not null))
    )`.execute(db)
    // HLD-4: one statement's Holdings in one Account on one day, and where they came from (#56 review findings 3, 7, 9): the
    // Document, the depository's statement id, and the file's hash, so the same statement is never read twice; and the
    // Balance snapshot it wrote, the only one it ever replaces.
    await sql`create table holding_set (
      id text not null primary key,
      account_id text not null references account (id),
      on_date text not null,
      value_minor integer not null,
      snapshot_id text references balance_snapshot (id),
      document_id text references document (id) on delete set null,
      statement_key text,
      content_hash text not null
    )`.execute(db)
    await sql`create index holding_set_account_idx on holding_set (account_id, on_date)`.execute(db)
    await sql`create index holding_set_statement_idx on holding_set (statement_key)`.execute(db)
    await sql`create index holding_set_hash_idx on holding_set (content_hash)`.execute(db)
    // HLD-2: units exactly as the statement prints them, and its own label for the Instrument (#56 review finding 2); the value
    // it states (HLD-30), and for a folio what it says was invested.
    await sql`create table holding (
      id text not null primary key,
      set_id text not null references holding_set (id),
      instrument_id text not null references instrument (id),
      label text not null,
      units text not null,
      folio text,
      value_minor integer,
      invested_minor integer
    )`.execute(db)
    await sql`create index holding_set_idx on holding (set_id)`.execute(db)
  },
}

/**
 * An upsert into `value_due` for a trigger: the Accounts `select` names (its columns: the Account twice, as id and Account, and
 * the day) are due again from that day, or from an earlier one already noted (HLD-32). The select needs a WHERE, so
 * SQLite reads the upsert as one.
 */
const due = (select: string) => `insert into value_due (id, account_id, from_date) ${select} on conflict (account_id) do update set from_date = min(from_date, excluded.from_date);`
/** The Accounts holding, in any set, an Instrument `where` names, due from `day`. */
const holding = (where: string, day: string) =>
  due(`select distinct holding_set.account_id, holding_set.account_id, ${day} from holding_set join holding on holding.set_id = holding_set.id join instrument on instrument.id = holding.instrument_id where ${where}`)

const m0033: Migration = {
  // Prices, rates and what each Account is worth each day (HLD-11 to HLD-16, HLD-22, HLD-32 to HLD-34).
  up: async (db: Kysely<unknown>) => {
    // HLD-12: a held Instrument's price on a day, from the feed that prices it. Not family data.
    await sql`create table price (
      id text not null primary key,
      instrument_id text not null references instrument (id),
      on_date text not null,
      price text not null,
      source text not null,
      unique (instrument_id, on_date)
    )`.execute(db)
    // HLD-11: INR for one unit of a currency on a day.
    await sql`create table fx_rate (
      id text not null primary key,
      currency text not null,
      on_date text not null,
      rate text not null,
      source text not null,
      unique (currency, on_date)
    )`.execute(db)
    // HLD-13: the days each feed published a file (open), and the weekdays it has none (a holiday).
    await sql`create table price_day (
      id text not null primary key,
      feed text not null,
      on_date text not null,
      open integer not null check (open in (0, 1)),
      unique (feed, on_date)
    )`.execute(db)
    // HLD-31: each feed's fetches: the newest day it covers, the day it was last tried (once a day), the last day it failed,
    // since when it fails and on how many distinct days, and the rows its last file skipped.
    await sql`create table price_feed (
      id text not null primary key,
      feed text not null unique,
      newest_day text,
      tried_on text,
      failed_on text,
      failing_since text,
      failed_days integer not null default 0,
      skipped integer not null default 0
    )`.execute(db)
    // Which feed prices it; the earliest day it is held (HLD-33) and the earliest its prices go back to; the feed naming it.
    for (const column of ['feed', 'wanted_from', 'priced_from', 'named_from']) await sql.raw(`alter table instrument add column ${column} text`).execute(db)
    // HLD-22: what an Account adds to net worth on a day, in the Home currency (a debt below zero), and how many of its
    // Holdings that day had no current price, were valued from their statement, or could not be valued.
    await sql`create table account_value (
      id text not null primary key,
      account_id text not null references account (id) on delete cascade,
      on_date text not null,
      value_minor integer not null,
      stale integer not null default 0,
      from_statement integer not null default 0,
      unvalued integer not null default 0,
      unique (account_id, on_date)
    )`.execute(db)
    // HLD-32: an Account whose stored values are to be worked out again from a day on; written by the triggers below.
    await sql`create table value_due (
      id text not null primary key,
      account_id text not null unique references account (id) on delete cascade,
      from_date text not null
    )`.execute(db)

    // "History follows the facts" (ADR 0003): anything dated that an Account's value is built from, added, changed or
    // removed, by any route or job, makes the Account due from that day. Triggers, so no way of writing a fact misses one.
    const set = (row: 'new' | 'old') => due(`select account_id, account_id, on_date from holding_set where id = ${row}.set_id`)
    const own = (row: 'new' | 'old') => due(`select ${row}.account_id, ${row}.account_id, ${row}.on_date where true`)
    const overdraft = (row: 'new' | 'old') => due(`select id, id, ${row}.on_date from account where id = ${row}.account_id and kind = 'overdraft_loan'`)
    const triggers: [name: string, on: string, body: string][] = [
      ['set_in', 'after insert on holding_set', own('new')],
      ['set_out', 'after delete on holding_set', own('old')],
      ['set_moved', 'after update of account_id, on_date on holding_set', own('old') + own('new')],
      ['holding_in', 'after insert on holding', set('new')],
      ['holding_out', 'after delete on holding', set('old')],
      ['holding_changed', 'after update on holding', set('old') + set('new')],
      ['snapshot_in', 'after insert on balance_snapshot', own('new')],
      ['snapshot_out', 'after delete on balance_snapshot', own('old')],
      ['snapshot_changed', 'after update of account_id, on_date, amount_minor on balance_snapshot', own('old') + own('new')],
      // An Overdraft loan is valued from its Transactions (HLD-18).
      ['transaction_in', 'after insert on "transaction"', overdraft('new')],
      ['transaction_out', 'after delete on "transaction"', overdraft('old')],
      ['transaction_changed', 'after update of account_id, on_date, amount_minor, direction on "transaction"', overdraft('old') + overdraft('new')],
      ['account_changed', 'after update of kind, currency on account', due(`select new.id, new.id, '0000-01-01' where true`)],
      // A price, a rate or a feed's day that arrives late changes the days from its own on (HLD-13, HLD-32). A rate for the Home
      // currency converts every other currency into it, so it makes every Account due (review finding 9).
      ['price_in', 'after insert on price', holding('instrument.id = new.instrument_id', 'new.on_date')],
      ['price_changed', 'after update of price on price', holding('instrument.id = new.instrument_id', 'new.on_date')],
      ['feed_day_in', 'after insert on price_day', holding('instrument.feed = new.feed', 'new.on_date')],
      ['rate_in', 'after insert on fx_rate', holding('instrument.currency = new.currency', 'new.on_date') + due('select id, id, new.on_date from account where currency = new.currency or new.currency = (select home_currency from almirah)')],
      ['rate_changed', 'after update of rate on fx_rate', holding('instrument.currency = new.currency', 'new.on_date') + due('select id, id, new.on_date from account where currency = new.currency or new.currency = (select home_currency from almirah)')],
    ]
    for (const [name, on, body] of triggers) await sql.raw(`create trigger value_due_${name} ${on} begin ${body} end`).execute(db)
    // HLD-33: the earliest day each Instrument is held, which its price history is fetched back to.
    await sql`create trigger instrument_held_from after insert on holding begin
      update instrument set wanted_from = min(coalesce(wanted_from, (select on_date from holding_set where id = new.set_id)), (select on_date from holding_set where id = new.set_id))
      where id = new.instrument_id;
    end`.execute(db)
    // What was there before: every Account worked out from its first fact, every Instrument wanted from its first day held.
    await sql`insert into value_due (id, account_id, from_date) select id, id, '0000-01-01' from account`.execute(db)
    await sql`update instrument set wanted_from = (select min(holding_set.on_date) from holding join holding_set on holding_set.id = holding.set_id where holding.instrument_id = instrument.id)`.execute(db)
  },
}

const m0034: Migration = {
  // HLD-6, HLD-7, HLD-17: investment Transactions, from a CDSL eCAS's own transactions, INDmoney's US stock emails or a
  // Member, and the company names a Member tied to a US ticker.
  up: async (db: Kysely<unknown>) => {
    // One movement of units, or money, for one Instrument in one Account. `amount_minor` is what was paid or got back, in
    // `currency`, as stated (null: not stated); `note` says in words anything worked out rather than stated. A statement's
    // rows go with the Holding set they came with; an email's carry its order id, so the same email is never two.
    await sql`create table investment_transaction (
      id text not null primary key,
      account_id text not null references account (id),
      instrument_id text references instrument (id),
      on_date text not null,
      kind text not null check (kind in ('buy', 'sell', 'in', 'out', 'dividend', 'opening')),
      units text not null,
      amount_minor integer,
      currency text not null,
      folio text,
      description text not null default '',
      note text,
      source text not null check (source in ('statement', 'email', 'member')),
      holding_set_id text references holding_set (id) on delete cascade,
      capture_id text references capture (id) on delete set null,
      reference text,
      check (instrument_id is not null or kind = 'dividend'),
      unique (account_id, reference)
    )`.execute(db)
    await sql`create index investment_transaction_holding_idx on investment_transaction (account_id, instrument_id, on_date)`.execute(db)
    // A company's name as INDmoney's buy emails write it, tied to the US Instrument a Member said it is (never guessed). The
    // Member's own: another Member's emails never use it (review finding 2). A name answered with two Instruments is ambiguous.
    await sql`create table instrument_alias (
      id text not null primary key,
      person_id text not null references person (id),
      private integer not null default 1 check (private in (0, 1)),
      instrument_id text not null references instrument (id),
      name text not null,
      unique (person_id, name, instrument_id)
    )`.execute(db)
    // Review findings 3, 14: a Member's (or, with #59, the Cross-check's) word that an Account's units of an Instrument worked out
    // from emails were right on a day.
    await sql`create table units_check (
      id text not null primary key,
      account_id text not null references account (id) on delete cascade,
      instrument_id text not null references instrument (id),
      on_date text not null,
      units text not null,
      source text not null check (source in ('member', 'cross-check'))
    )`.execute(db)
    // Review finding 4: the first day of the statement period a set came from, so a month with no statement shows.
    await sql`alter table holding_set add column from_date text`.execute(db)
  },
}

const m0037: Migration = {
  // HLD-24 to HLD-28: what the INDmoney Cross-check found for one of INDmoney's codes, held for its Member alone: both
  // figures, what it was matched to (an Instrument, or for EPF, NPS and PPF an Account) and whether the Member chose it
  // (HLD-28: remembered for the code), and the Capture behind its Review item while one waits.
  up: async (db: Kysely<unknown>) => {
    await sql`create table cross_check (
      id text not null primary key,
      person_id text not null references person (id),
      code text not null,
      asset_type text not null,
      name text not null,
      status text not null check (status in ('agrees', 'differs', 'unmatched', 'kept', 'held', 'not held', 'gone')),
      target_id text,
      chosen integer not null default 0 check (chosen in (0, 1)),
      their_units text,
      their_value_minor integer not null,
      our_units text,
      our_value_minor integer,
      checked_on text not null,
      capture_id text references capture (id) on delete set null,
      unique (person_id, asset_type, code)
    )`.execute(db)
  },
}

const m0038: Migration = {
  // Final review, privacy 5: what rules and the model read was stored with long numbers whole. Each run of nine or more digits
  // keeps its last four, as it is stored from now on (the masking as it was when this shipped, written out, never imported).
  up: async (db: Kysely<unknown>) => {
    const mask = (text: string) => text.replace(/\d{9,}/g, (run) => 'X'.repeat(run.length - 4) + run.slice(-4))
    const maskJson = (text: string) => JSON.stringify(JSON.parse(text), (_key, value: unknown) => (typeof value === 'string' ? mask(value) : value))
    const columns = [
      ['capture', 'fields', maskJson],
      ['transaction', 'description', mask],
      ['payee_alias', 'raw', mask],
      ['bill', 'instruction', mask],
    ] as const
    for (const [table, column, masked] of columns) {
      const rows = await sql<{ id: string; value: string }>`select id, ${sql.ref(column)} as value from ${sql.table(table)} where ${sql.ref(column)} glob '*[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]*'`.execute(db)
      for (const row of rows.rows) {
        const value = masked(row.value)
        if (value !== row.value) await sql`update ${sql.table(table)} set ${sql.ref(column)} = ${value} where id = ${row.id}`.execute(db)
      }
    }
  },
}

const m0039: Migration = {
  // Final review, privacy 6 and 7: whether a Transaction waits on "Is this a Transfer?", on the Transaction, so every Member
  // who sees it leaves it out of spending and Bills alike, whoever the question is held for. Cleared when the question goes.
  up: async (db: Kysely<unknown>) => {
    await sql`alter table "transaction" add column transfer_waiting integer not null default 0 check (transfer_waiting in (0, 1))`.execute(db)
    await sql`create trigger transfer_answered after delete on review_item when old.kind = 'finance.transfer' begin
      update "transaction" set transfer_waiting = 0 where transfer_waiting = 1 and id in (select transaction_id from transaction_capture where capture_id = old.capture_id);
    end`.execute(db)
  },
}

const m0040: Migration = {
  // Final review, privacy 10: an Instrument no Holding holds any more is wanted from no day, so its ticker is sent to no feed.
  up: async (db: Kysely<unknown>) => {
    await sql`create trigger instrument_no_longer_held after delete on holding when not exists (select 1 from holding where instrument_id = old.instrument_id) begin
      update instrument set wanted_from = null where id = old.instrument_id;
    end`.execute(db)
    await sql`update instrument set wanted_from = null where not exists (select 1 from holding where holding.instrument_id = instrument.id)`.execute(db)
  },
}

const m0041: Migration = {
  // Health 1: a Member can always leave. Each foreign key the leave path can reach, decided:
  // - transfer.to_account_id: the Transfer goes with the Account it went into (below). Its debit cascades (0018), its credit
  //   is set null (0018); the shared side that stays is a plain Transaction again.
  // - holding_set.snapshot_id: kept; a Holding set is deleted before the Balance snapshot it names (leave.test.ts checks it).
  // - Every other one into a table leaving deletes (account, its children, payee) is from a child that goes first: kept, so a
  //   Payee still named is never deleted by accident (`leftBehind`). Person and member rows are never deleted.
  // SQLite cannot change a foreign key's action without rebuilding the table, so the first is a trigger that runs before it.
  up: async (db: Kysely<unknown>) => {
    await sql`create trigger transfer_into_gone before delete on account begin
      delete from transfer where to_account_id = old.id;
    end`.execute(db)
  },
}

const m0042: Migration = {
  // Health 6: every price, feed day or rate written finds the Holdings of its Instruments; a statement row its siblings.
  up: async (db: Kysely<unknown>) => {
    await sql`create index holding_instrument_idx on holding (instrument_id, set_id)`.execute(db)
    await sql`create index capture_document_idx on capture (document_id, kind)`.execute(db)
  },
}

export const migrations: Record<string, Migration> = {
  '0007_finance_account': m0007,
  '0012_finance_transactions': m0012,
  '0013_finance_merging': m0013,
  '0015_finance_review': m0015,
  '0017_finance_transfers': m0017,
  '0018_finance_one_sided_transfers': m0018,
  '0021_finance_payees_and_categories': m0021,
  '0024_finance_bills': m0024,
  '0030_finance_holdings': m0030,
  '0031_finance_statements': m0031,
  '0032_finance_overdraft': m0032,
  '0033_finance_prices': m0033,
  '0034_finance_investment_transactions': m0034,
  // 0035 is #62's (core), 0036 the INDmoney connection (core).
  '0037_finance_cross_check': m0037,
  '0038_finance_masked_numbers': m0038,
  '0039_finance_transfer_waiting': m0039,
  '0040_finance_instrument_no_longer_held': m0040,
  '0041_finance_leaving_links': m0041,
  '0042_finance_indexes': m0042,
}
