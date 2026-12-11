import { readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SafeError } from '../safe-error.ts'
import { newId } from './id.ts'

/** A lock not refreshed for this long is taken to be left by a holder that stopped. */
const FRESH_MS = 30_000
const REFRESH_MS = 10_000

const holding = {
  server: 'The Almirah is running on this data folder. Stop it first (docker compose stop almirah), then run this again.',
  restore: 'A restore is running on this data folder. Wait for it to finish; if none is, this clears itself within 30 seconds.',
  key: 'The master key is being written for this data folder. Try again in a moment; if nothing is writing it, this clears itself within 30 seconds.',
  demo: 'The synthetic Almirah is being loaded into this data folder. Wait for it to finish; if nothing is loading it, this clears itself within 30 seconds.',
}

/** Who holds a lock, from what it says; an unreadable one is taken to be the server. */
const heldBy = (text: string): keyof typeof holding => (text.startsWith('restore') ? 'restore' : text.startsWith('key') ? 'key' : text.startsWith('demo') ? 'demo' : 'server')

/**
 * `DATA_DIR/almirah.lock` (review finding 3): the server holds it while it runs, `almirah restore` while it works, and
 * `almirah key` while it writes a key, and `almirah demo` while it loads the synthetic Almirah, so none of them touch one data folder at once, even from two containers, which
 * cannot see each other's processes. The holder refreshes it every 10 seconds; one not refreshed for 30 is taken over.
 * Two takers of one stale lock at the same instant could both believe they hold it, so `held()` is checked again before
 * anything is changed.
 */
export function holdDataLock(dataDir: string, holder: keyof typeof holding) {
  const file = join(dataDir, 'almirah.lock')
  const mine = `${holder} ${newId()}`
  const take = () => writeFileSync(file, mine, { flag: 'wx', mode: 0o600 })
  try {
    take()
  } catch (e) {
    if (!(e instanceof Error && 'code' in e && e.code === 'EEXIST')) throw e
    if (Date.now() - statSync(file).mtimeMs < FRESH_MS) throw new SafeError(holding[heldBy(readFileSync(file, 'utf8'))])
    rmSync(file, { force: true })
    take()
  }
  const refresh = setInterval(() => {
    try {
      utimesSync(file, new Date(), new Date())
    } catch {}
  }, REFRESH_MS)
  // It must not keep the process alive. Node's timer has `unref`; the client's type check sees the DOM's number.
  const handle: { unref?: () => void } = Object(refresh)
  handle.unref?.()
  const held = () => {
    try {
      return readFileSync(file, 'utf8') === mine
    } catch {
      return false
    }
  }
  return {
    held,
    release() {
      clearInterval(refresh)
      if (held()) rmSync(file, { force: true })
    },
  }
}
