import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database, Db } from '../db/open.ts'

/** The owner of a secret that belongs to the Almirah, not to one Member. */
export const ALMIRAH = 'almirah'

export interface Secrets {
  /** Given `within`, a transaction, the secret is kept only if that transaction commits. */
  set(name: string, owner: string, value: string, within?: Kysely<Database>): Promise<void>
  /** Keeps the secret only if none of that name and owner exists: one write, so two at once cannot both succeed. True when it was kept. */
  add(name: string, owner: string, value: string): Promise<boolean>
  /** For server code that uses the secret. Never pass the result to a response, a log or the AI (OPS-11, OPS-12). */
  get(name: string, owner: string): Promise<string | undefined>
  /** The names of the secrets this owner has set, which is all the app may show (OPS-11). */
  names(owner: string): Promise<string[]>
  delete(name: string, owner: string, within?: Kysely<Database>): Promise<void>
}

/** Secrets encrypted with AES-256-GCM under the master key (OPS-10, ADR 0007). */
export function createSecrets({ db, masterKey }: { db: Db; masterKey: Buffer }): Secrets {
  // The owner and name are authenticated with the value, so a row copied onto another does not decrypt.
  const bound = (name: string, owner: string) => Buffer.from(JSON.stringify([owner, name]))

  const encrypt = (name: string, owner: string, value: string) => {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', masterKey, iv).setAAD(bound(name, owner))
    // Stored as: 12-byte IV, 16-byte tag, ciphertext.
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body])
  }

  return {
    async add(name, owner, value) {
      const added = await db.insertInto('secret').values({ owner, name, encrypted_value: encrypt(name, owner, value) }).onConflict((c) => c.columns(['owner', 'name']).doNothing()).executeTakeFirst()
      return added.numInsertedOrUpdatedRows === 1n
    },

    async set(name, owner, value, within = db) {
      const encrypted_value = encrypt(name, owner, value)
      await within
        .insertInto('secret')
        .values({ owner, name, encrypted_value })
        .onConflict((c) => c.columns(['owner', 'name']).doUpdateSet({ encrypted_value }))
        .execute()
    },

    async get(name, owner) {
      const row = await db
        .selectFrom('secret')
        .select('encrypted_value')
        .where('owner', '=', owner)
        .where('name', '=', name)
        .executeTakeFirst()
      if (!row) return undefined
      const stored = row.encrypted_value
      const decipher = createDecipheriv('aes-256-gcm', masterKey, stored.subarray(0, 12))
        .setAAD(bound(name, owner))
        .setAuthTag(stored.subarray(12, 28))
      return Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]).toString('utf8')
    },

    async delete(name, owner, within = db) {
      await within.deleteFrom('secret').where('owner', '=', owner).where('name', '=', name).execute()
    },

    async names(owner) {
      const rows = await db.selectFrom('secret').select('name').where('owner', '=', owner).orderBy('name').execute()
      return rows.map((row) => row.name)
    },
  }
}
