import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import pkg from '../../package.json' with { type: 'json' }
import { createApp, migrations } from '../app.ts'
import { holdDataLock } from '../core/db/lock.ts'
import { openDatabase } from '../core/db/open.ts'
import { markDemo } from '../core/demo.ts'
import { SafeError } from '../core/safe-error.ts'
import { loadMasterKey } from '../core/secrets/master-key.ts'
import { createSecrets } from '../core/secrets/secrets.ts'
import { createVisibility } from '../core/visibility/visibility.ts'
import { loadSynthetic, seed, type Seed } from './synthetic.ts'

/**
 * `almirah demo` (ASK-26, review findings 1 and 4): the Synthetic Almirah, built in a staging database beside the real one
 * through the app's own setup, invites and Writers, marked as a demo, and moved into place only once complete. Refused when
 * the Almirah already has a Member. A failure leaves nothing behind, and the data folder's lock is released however it ends.
 * Returns each Member's password, made for this load: shown once, kept nowhere but as the sign-in's hashes.
 */
export async function loadDemo({ dataDir, keysDir, data = seed }: { dataDir: string; keysDir: string; data?: Seed }) {
  mkdirSync(dataDir, { recursive: true })
  const lock = holdDataLock(dataDir, 'demo')
  let staging: string | undefined
  try {
    const target = join(dataDir, 'almirah.db')
    if (existsSync(target)) {
      const db = await openDatabase({ dataDir, version: pkg.version, migrations })
      const member = await db.selectFrom('member').select('id').limit(1).executeTakeFirst().finally(() => db.destroy())
      if (member) throw new SafeError('This Almirah already has a Member: the demo loads only into a fresh one.')
    }
    const masterKey = loadMasterKey({ keysDir, dataDir })
    staging = mkdtempSync(join(dataDir, '.demo-'))
    const db = await openDatabase({ dataDir: staging, version: pkg.version, migrations })
    let passwords: Record<string, string>
    try {
      const visibility = createVisibility(db)
      const setupPassword = randomBytes(16).toString('hex')
      const app = await createApp({ db, secrets: createSecrets({ db, masterKey }), visibility, documentsDir: join(staging, 'documents'), setupPassword, log: () => {} })
      ;({ passwords } = await loadSynthetic({ app, db, visibility }, setupPassword, data))
      await markDemo(db)
    } finally {
      // Closing checkpoints its journal into the one file that is moved.
      await db.destroy()
    }
    for (const suffix of ['-wal', '-shm']) rmSync(`${target}${suffix}`, { force: true })
    renameSync(join(staging, 'almirah.db'), target)
    return { passwords, people: data.people }
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true })
    lock.release()
  }
}
