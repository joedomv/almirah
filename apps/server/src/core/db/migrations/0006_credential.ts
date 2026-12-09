import { sql, type Kysely } from 'kysely'

// better-auth's `account` table (one row per way of signing in) becomes `credential`,
// because in Almirah an Account is something with a balance (GLOSSARY) and Finance owns that table name.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table account rename to credential`.execute(db)
  await sql`drop index "account_userId_idx"`.execute(db)
  await sql`create index "credential_userId_idx" on credential ("userId")`.execute(db)
}
