import { sql, type Kysely } from 'kysely'
import type { Migration } from 'kysely/migration'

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

export const migrations: Record<string, Migration> = { '0007_finance_account': m0007 }
