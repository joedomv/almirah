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
  role: 'full' | 'limited'
  /** A Dependent who gets a login (HH-20): their Person is kept. Left out, a new Person is made. */
  personId?: string | null
}

/**
 * Makes a Member with a password, and their Person unless they already have one (HH-6, HH-15, HH-20).
 * Public sign-up is off, so setup and invites are the only callers. Returns what to run inside the caller's
 * transaction, which gives the new Member's Person id.
 */
export async function prepareMember(auth: Auth, { name, email, password, at, role, personId }: NewMember) {
  // Hashed before the transaction opens: it is slow, and SQLite holds one writer.
  const hash = await (await auth.$context).password.hash(password)
  return async (trx: Transaction<Database>) => {
    const person = personId ?? newId()
    const memberId = newId()
    if (!personId) await trx.insertInto('person').values({ id: person, name }).execute()
    await trx
      .insertInto('member')
      .values({ id: memberId, name, email: email.toLowerCase(), emailVerified: 1, createdAt: at, updatedAt: at, personId: person, role })
      .execute()
    await trx
      .insertInto('credential')
      .values({ id: newId(), accountId: memberId, providerId: 'credential', userId: memberId, password: hash, createdAt: at, updatedAt: at })
      .execute()
    return person
  }
}
