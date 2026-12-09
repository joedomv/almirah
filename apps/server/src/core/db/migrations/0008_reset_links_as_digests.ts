import { sql, type Kysely } from 'kysely'

// Reset links are now stored as a digest (ADR 0007). Any link saved before that, in plain text, is deleted: a Member
// who still needs one gets a new link. A digest is `reset-password:` and 43 base64url characters; the plain links were
// `reset-password:` and 32.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`delete from verification where identifier like 'reset-password:%' and length(identifier) <> 58`.execute(db)
}
