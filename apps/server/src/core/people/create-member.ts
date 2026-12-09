import type { Transaction } from 'kysely'
import { newId } from '../db/id.ts'
import type { Database } from '../db/open.ts'
import type { Auth } from './auth.ts'

export interface NewMember {
  name: string
  email: string
  password: string
  /** ISO time the Member is created at. */
  at: string
}

/**
 * Makes a Person and their Member with a password (HH-6, HH-15). Public sign-up is off, so setup and
 * invites are the only callers. Returns what to run inside the caller's transaction.
 * shortcut: every Member is a Full Member until roles exist (#38).
 */
export async function prepareMember(auth: Auth, { name, email, password, at }: NewMember) {
  // Hashed before the transaction opens: it is slow, and SQLite holds one writer.
  const hash = await (await auth.$context).password.hash(password)
  return async (trx: Transaction<Database>) => {
    const personId = newId()
    const memberId = newId()
    await trx.insertInto('person').values({ id: personId, name }).execute()
    await trx
      .insertInto('member')
      .values({ id: memberId, name, email: email.toLowerCase(), emailVerified: 1, createdAt: at, updatedAt: at, personId, role: 'full' })
      .execute()
    await trx
      .insertInto('credential')
      .values({ id: newId(), accountId: memberId, providerId: 'credential', userId: memberId, password: hash, createdAt: at, updatedAt: at })
      .execute()
  }
}
