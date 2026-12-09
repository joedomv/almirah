import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from './app.ts'
import { openDatabase } from './core/db/open.ts'
import { createSecrets } from './core/secrets/secrets.ts'

/** For tests: a set-up server, and `signedIn(init)`, which adds the first Member's session to a request. Its time is `clock.now`, or `now` when given. */
export async function startSignedIn(now?: () => number) {
  const dataDir = mkdtempSync(join(tmpdir(), 'almirah-'))
  const db = await openDatabase({ dataDir, version: '1.0.0' })
  const secrets = createSecrets({ db, masterKey: randomBytes(32) })
  const clock = { now: Date.now() }
  let token = ''
  const app = await createApp({ db, secrets, now: now ?? (() => clock.now), log: (line) => (token = /[0-9a-f]{32}/.exec(line)![0]) })
  const res = await app.request('/setup', {
    method: 'POST',
    body: new URLSearchParams({ token, almirahName: 'The Example Family', name: 'Asha Example', email: 'asha@example.test', password: 'made-up horse battery' }),
  })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!
  const signedIn = (init: RequestInit = {}): RequestInit => ({ ...init, headers: { ...(init.headers as Record<string, string>), cookie } })
  return { app, db, secrets, signedIn, dataDir, clock }
}
