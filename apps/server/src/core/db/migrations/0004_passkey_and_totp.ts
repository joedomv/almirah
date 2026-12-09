import { sql, type Kysely } from 'kysely'

// A Member's passkeys and TOTP (HH-8). Both tables are better-auth's, so they keep its camelCase columns.
// The TOTP secret and backup codes are stored encrypted by better-auth, under the cookie-signing secret (OPS-10).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table member add column "twoFactorEnabled" integer default 0`.execute(db)
  await sql`create table totp (
    id text not null primary key,
    secret text not null,
    "backupCodes" text not null,
    "userId" text not null references member (id) on delete cascade,
    verified integer,
    "failedVerificationCount" integer,
    "lockedUntil" date
  )`.execute(db)
  await sql`create table passkey (
    id text not null primary key,
    name text,
    "publicKey" text not null,
    "userId" text not null references member (id) on delete cascade,
    "credentialID" text not null,
    counter integer not null,
    "deviceType" text not null,
    "backedUp" integer not null,
    transports text,
    "createdAt" date,
    aaguid text
  )`.execute(db)
  await sql`create index totp_secret_idx on totp (secret)`.execute(db)
  await sql`create index "totp_userId_idx" on totp ("userId")`.execute(db)
  await sql`create index "passkey_userId_idx" on passkey ("userId")`.execute(db)
  await sql`create index "passkey_credentialID_idx" on passkey ("credentialID")`.execute(db)
}
