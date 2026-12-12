import type { Kysely } from 'kysely'

// One row per secret (OPS-10). The owner is 'almirah' or a Member's id.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('secret')
    .addColumn('owner', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('encrypted_value', 'blob', (c) => c.notNull())
    .addPrimaryKeyConstraint('secret_pk', ['owner', 'name'])
    .execute()
}
