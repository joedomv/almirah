import { Hono } from 'hono'
import type { Core, SignedIn } from '../core.ts'
import type { Database, Db } from '../db/open.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'
import type { Declaration } from '../visibility/visibility.ts'

/** The backup password's secret (OPS-15, OPS-16), owned by the Almirah. */
export const PASSWORD = 'backup-password'

export type BackupTables = Pick<Database, 'backup_target' | 'almirah'>

export const backupTables: Record<string, Declaration> = {
  backup_target: { owner: null, internalUse: 'the backup jobs copy to every target and record how each went', example: { name: 'Made-up USB disk', folder: 'almirah', added_at: 0 } },
}

/** Where backups stand (APP-26): set up, put off by a Full Member, or not yet chosen. */
export type BackupState = 'ready' | 'later' | 'none'

export function createBackups({ db, secrets }: { db: Db; secrets: Secrets }) {
  return {
    /** Server bookkeeping, never an answer: whether a Source may be connected yet (APP-26). */
    async state(): Promise<BackupState> {
      const target = await db.selectFrom('backup_target').select('id').executeTakeFirst()
      if (target && (await secrets.names(ALMIRAH)).includes(PASSWORD)) return 'ready'
      const almirah = await db.selectFrom('almirah').select('backups_later').executeTakeFirst()
      return almirah?.backups_later ? 'later' : 'none'
    },
  }
}

export type Backups = ReturnType<typeof createBackups>

/** `/api/backups`: Manage → Backups (OPS-14 to OPS-16, APP-26). Only a Full Member manages backups (HH-29). */
export function backupsRoutes({ core, backups }: { core: Core; backups: Backups }) {
  return new Hono<SignedIn<BackupTables>>()
    .use(core.signedIn<BackupTables>('full'))
    .get('/targets', async (c) => {
      const rows = await c.var.scoped.selectFrom('backup_target').selectAll().orderBy('added_at').execute()
      return c.json({ state: await backups.state(), targets: rows }, 200)
    })
    // APP-26: "later". Connecting a Source is allowed, and Home warns until backups are set up.
    .post('/later', async (c) => {
      await c.var.scoped.update('almirah', '1', { backups_later: 1 })
      return c.body(null, 204)
    })
}
