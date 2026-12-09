import pkg from '../package.json' with { type: 'json' }
import { migrations } from './app.ts'
import { openDatabase } from './core/db/open.ts'
import { createResetLink } from './core/people/reset-link.ts'

// The operator's commands, run on the server itself: `almirah <command>` in the container.
const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}

const [command, email] = process.argv.slice(2)
if (command !== 'reset-password' || !email) fail('Usage: almirah reset-password <email>')

// HH-12: for a Member who forgot their password when no other Member can help.
const db = await openDatabase({ dataDir: process.env.DATA_DIR ?? 'data', version: pkg.version, migrations })
const path = await createResetLink(db, email!)
await db.destroy()
if (!path) fail(`No Member signs in with ${email}.`)
console.log(`Add this to your server's address and open it. It works once, for one hour:\n${path}`)
