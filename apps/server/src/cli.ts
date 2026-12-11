import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import pkg from '../package.json' with { type: 'json' }
import { createApp, migrations } from './app.ts'
import { restore } from './core/backups/restore.ts'
import { holdDataLock } from './core/db/lock.ts'
import { openDatabase } from './core/db/open.ts'
import { createResetLink } from './core/people/reset-link.ts'
import { safeMessage } from './core/safe-error.ts'
import { loadMasterKey } from './core/secrets/master-key.ts'
import { createSecrets } from './core/secrets/secrets.ts'
import { loadSynthetic, seed, type Seed } from './eval/synthetic.ts'

// The operator's commands, run on the server itself: `almirah <command>` in the container.
const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}

const USAGE = `Usage:
  almirah reset-password <email>
  almirah key
  almirah restore --from <remote:folder> [--config <rclone.conf>] [--date YYYY-MM-DD] [--force]
  almirah demo [<file>]`

const [command, ...rest] = process.argv.slice(2)
const dataDir = process.env.DATA_DIR ?? 'data'

if (command === 'reset-password') {
  const email = rest[0] ?? fail(USAGE)
  // HH-12: for a Member who forgot their password when no other Member can help.
  const db = await openDatabase({ dataDir, version: pkg.version, migrations })
  const path = await createResetLink(db, email)
  await db.destroy()
  if (!path) fail(`No Member signs in with ${email}.`)
  console.log(`Add this to your server's address and open it. It works once, for one hour:\n${path}`)
} else if (command === 'key') {
  // OPS-5, OPS-9: the one step that writes to keys/, run by compose's `keys` service before the server, which then
  // mounts keys/ read-only. With a key already there it only reads it, and needs no lock: a running server holds it.
  // A missing key is written under the data folder's lock, so never while a restore is putting one in place, and
  // loadMasterKey checks again under it; beside a database with no key it refuses, as the server does (OPS-13).
  const keysDir = process.env.KEYS_DIR ?? 'keys'
  try {
    if (existsSync(join(keysDir, 'master.key'))) loadMasterKey({ keysDir, dataDir })
    else {
      mkdirSync(dataDir, { recursive: true })
      const lock = holdDataLock(dataDir, 'key')
      try {
        loadMasterKey({ keysDir, dataDir })
      } finally {
        lock.release()
      }
    }
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e))
  }
} else if (command === 'restore') {
  // OPS-24: run with the server stopped, as `docker compose run --rm keys almirah restore …` (the service that may write keys/).
  const { values } = parseArgs({ args: rest, options: { from: { type: 'string' }, config: { type: 'string' }, date: { type: 'string' }, force: { type: 'boolean' } } })
  if (!values.from || (values.date && !/^\d{4}-\d{2}-\d{2}$/.test(values.date))) fail(USAGE)
  // Asked for, never an argument: a command line is readable by every process on the host (ADR 0007).
  const password = await ask('The backup password: ')
  try {
    await restore({ dataDir, keysDir: process.env.KEYS_DIR ?? 'keys', from: values.from!, rcloneConfig: values.config, date: values.date, force: values.force, password, rclone: process.env.RCLONE || 'rclone', log: console.log })
  } catch (e) {
    // Restore says itself whether anything was changed.
    fail(safeMessage(e))
  }
} else if (command === 'demo') {
  // ASK-26: the synthetic Almirah (`eval/almirah.json`, or a file of the same shape), loaded into a fresh server, to show
  // the app with no real data. Run with the server stopped: `docker compose run --rm keys almirah demo`. Refused once
  // the Almirah has a Member.
  const keysDir = process.env.KEYS_DIR ?? 'keys'
  mkdirSync(dataDir, { recursive: true })
  const lock = holdDataLock(dataDir, 'demo')
  try {
    const masterKey = loadMasterKey({ keysDir, dataDir })
    const db = await openDatabase({ dataDir, version: pkg.version, migrations })
    const setupPassword = randomBytes(16).toString('hex')
    const app = await createApp({ db, secrets: createSecrets({ db, masterKey }), documentsDir: join(dataDir, 'documents'), setupPassword, log: () => {} })
    const data: Seed = rest[0] ? JSON.parse(readFileSync(rest[0], 'utf8')) : seed
    await loadSynthetic(app, db, setupPassword, data)
    await db.destroy()
    console.log(`Loaded "${data.almirah.name}", made up from start to end. Start the server and sign in as:`)
    for (const person of data.people) console.log(`  ${person.email}  ${person.password}`)
  } catch (e) {
    fail(safeMessage(e))
  } finally {
    lock.release()
  }
} else {
  fail(USAGE)
}

/** One line from stdin. On a terminal it is not echoed. */
async function ask(prompt: string): Promise<string> {
  const input = process.stdin
  if (input.isTTY) {
    process.stdout.write(prompt)
    input.setRawMode(true)
  }
  let line = ''
  for await (const chunk of input) {
    const text = String(chunk)
    if (text.includes('\u0003')) process.exit(130)
    const end = text.search(/[\r\n]/)
    line += end === -1 ? text : text.slice(0, end)
    if (end !== -1) break
  }
  if (input.isTTY) {
    input.setRawMode(false)
    process.stdout.write('\n')
  }
  input.pause()
  return line
}
