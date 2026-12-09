import { randomBytes } from 'node:crypto'
import { sql, type Kysely } from 'kysely'

// The Almirah, its Persons, and the sign-in tables (HH-6, HH-7, HH-9).
// `member`, `session`, `account` and `verification` are better-auth's tables, so they keep its camelCase columns.
export async function up(db: Kysely<unknown>): Promise<void> {
  // One server holds one Almirah: the check keeps it to a single row.
  await sql`create table almirah (
    id integer primary key check (id = 1),
    name text not null,
    home_currency text not null,
    public_key text not null,
    private_key text not null
  )`.execute(db)
  await sql`create table person (
    id text not null primary key,
    name text not null,
    date_of_birth text,
    relationship text
  )`.execute(db)
  await sql`create table member (
    id text not null primary key,
    name text not null,
    email text not null unique,
    "emailVerified" integer not null,
    image text,
    "createdAt" date not null,
    "updatedAt" date not null,
    "personId" text not null unique references person (id),
    role text not null check (role in ('full', 'limited'))
  )`.execute(db)
  await sql`create table session (
    id text not null primary key,
    "expiresAt" date not null,
    token text not null unique,
    "createdAt" date not null,
    "updatedAt" date not null,
    "ipAddress" text,
    "userAgent" text,
    "userId" text not null references member (id) on delete cascade
  )`.execute(db)
  // better-auth keeps the password hash here, one row per way of signing in.
  await sql`create table account (
    id text not null primary key,
    "accountId" text not null,
    "providerId" text not null,
    "userId" text not null references member (id) on delete cascade,
    "accessToken" text,
    "refreshToken" text,
    "idToken" text,
    "accessTokenExpiresAt" date,
    "refreshTokenExpiresAt" date,
    scope text,
    password text,
    "createdAt" date not null,
    "updatedAt" date not null
  )`.execute(db)
  await sql`create table verification (
    id text not null primary key,
    identifier text not null,
    value text not null,
    "expiresAt" date not null,
    "createdAt" date not null,
    "updatedAt" date not null
  )`.execute(db)
  await sql`create index "session_userId_idx" on session ("userId")`.execute(db)
  await sql`create index "account_userId_idx" on account ("userId")`.execute(db)
  await sql`create index verification_identifier_idx on verification (identifier)`.execute(db)
  // The key that signs session cookies. It never leaves the database.
  await sql`insert into meta (key, value) values ('auth_secret', ${randomBytes(32).toString('hex')})`.execute(db)
}
