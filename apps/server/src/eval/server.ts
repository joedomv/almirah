import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pkg from '../../package.json' with { type: 'json' }
import { createApp, migrations } from '../app.ts'
import { createModels, type Job, type Provider } from '../core/ai/models.ts'
import type { Spend } from '../core/ai/spend.ts'
import type { Fetch } from '../core/ai/transport.ts'
import { openDatabase } from '../core/db/open.ts'
import { createSecrets } from '../core/secrets/secrets.ts'
import { createVisibility } from '../core/visibility/visibility.ts'
import { loadSynthetic, seed, type Seed } from './synthetic.ts'

/**
 * A throwaway server holding the synthetic Almirah, its clock at 10:00 on the file's `today` in the Almirah's zone, for the
 * eval (ASK-26). Its jobs never run. `providers` adds models (a scripted one); `fetch` is how providers are reached;
 * `ollamaUrl` is OLLAMA_URL, a local model's address; `data` the seed, the file's unless given; `spend` where its cloud calls
 * are counted, the Almirah's when an eval is run from Manage (ASK-24); `alsoLocalOnly`, the Almirah's real local-only
 * setting, which a Model trial obeys; `answered`, told each model that answered.
 * `close()` removes it.
 */
export async function evalServer({ providers, fetch, ollamaUrl, data = seed, spend, alsoLocalOnly, answered }: { providers?: Record<string, Provider>; fetch?: Fetch; ollamaUrl?: string; data?: Seed; spend?: Spend; alsoLocalOnly?: (job: Job) => Promise<boolean>; answered?: (model: string) => void } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-eval-'))
  const db = await openDatabase({ dataDir, version: pkg.version, migrations })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })
  const models = createModels({ db, secrets, providers, fetch, ollamaUrl, spend, alsoLocalOnly, answered })
  const setupPassword = randomBytes(16).toString('hex')
  const now = () => Date.parse(`${seed.today}T04:30:00Z`)
  const visibility = createVisibility(db)
  const app = await createApp({ db, secrets, visibility, documentsDir: join(dataDir, 'documents'), models, setupPassword, now, timeZone: 'Asia/Kolkata', log: () => {} })
  const { sessions } = await loadSynthetic({ app, db, visibility }, setupPassword, data)
  return {
    app,
    db,
    secrets,
    models,
    sessions,
    close: async () => {
      await db.destroy()
      rmSync(dataDir, { recursive: true, force: true })
    },
  }
}
