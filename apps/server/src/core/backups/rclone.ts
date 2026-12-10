import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { MAX_FILE } from '../documents/documents.ts'
import { SafeError } from '../safe-error.ts'

/** The crypt remote everything goes through (OPS-15), and the remote it wraps. Named so no operator's own remote clashes. */
const SAFE = 'almirahsafe'
const TARGET = 'almirahtarget'

export interface RcloneOptions {
  /** The rclone binary: `RCLONE` in the environment, `rclone` on the PATH in the image. */
  bin: string
  /** Each run is killed after this long, so a hung target never holds anything for longer (OPS-23). */
  timeoutMs: number
  /** The most a run may print: a Document's file or a listing. Past it the run is stopped. The Document size limit by default. */
  maxBytes?: number
}

/** The backends a target may be (review finding 1). Wrappers (crypt, alias, union…) and everything else are refused. */
const BACKENDS = ['drive', 's3', 'b2', 'dropbox', 'onedrive', 'webdav', 'local']
/** Options rclone would run as a command or read as a local file, and reading the server's own credentials. */
const UNSAFE = /(_command|_cmd|_file|_path)$|^(ssh|env_auth)$/

/** A path with every link in the part that exists resolved, so a link cannot lead a folder into the data. */
function real(path: string) {
  let existing = resolve(path)
  const rest: string[] = []
  while (!existsSync(existing) && dirname(existing) !== existing) {
    rest.unshift(basename(existing))
    existing = dirname(existing)
  }
  return join(realpathSync(existing), ...rest)
}
const overlaps = (a: string, b: string) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep)

/**
 * Checks a target as a Full Member pastes it: one remote's lines as `rclone config` writes them, and the folder on it.
 * Only the backends in `BACKENDS`, no option that runs a command or reads a local file, one section, no control
 * characters; a local folder must be absolute and apart from `dataDir` and `keysDir`. Refusals never quote the
 * configuration, which holds tokens.
 */
export function checkTarget(text: string, folder: string, { dataDir, keysDir }: { dataDir: string; keysDir: string }): { config: Record<string, string> } | { error: string } {
  // Each line becomes one environment variable: a control character could hide a second one, or a second section.
  if (/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/.test(text) || /[\u0000-\u001f\u007f]/.test(folder)) return { error: 'The target cannot hold control characters.' }
  const config: Record<string, string> = {}
  let sections = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    if (/^\[[^\]]+\]$/.test(line)) {
      if (++sections > 1) return { error: 'Paste one remote only: one [section].' }
      continue
    }
    const pair = /^([a-z0-9_]+)\s*=\s*(.*)$/i.exec(line)
    if (!pair) return { error: 'Each line of the remote must be "key = value", as rclone config writes it.' }
    const key = pair[1]!.toLowerCase()
    if (UNSAFE.test(key)) return { error: `The option "${key}" cannot be used: paste credentials as rclone config writes them, not as a command or a file to read.` }
    config[key] = pair[2]!
  }
  if (!BACKENDS.includes(config.type ?? '')) return { error: `Only these kinds of target can be added: ${BACKENDS.join(', ')}.` }
  if (config.type === 'local') {
    if (!isAbsolute(folder)) return { error: 'A local target\'s folder must be a full path, such as /mnt/usb-disk/almirah.' }
    const where = real(folder)
    if ([dataDir, keysDir].some((dir) => overlaps(where, real(dir)))) return { error: 'A local target\'s folder must be apart from the Almirah\'s data and keys folders.' }
  }
  return { config }
}

/**
 * Runs rclone in a child process, bounded in time. Secrets travel only in the child's environment, which only this
 * user can read, never on its command line, which every process can (ADR 0007): the target's configuration as
 * `RCLONE_CONFIG_<REMOTE>_<KEY>` variables, the backup password obscured as crypt's `password`. Nothing of the server's
 * own environment is passed on but `PATH`, `HOME` and `NODE_ENV`.
 */
export function createRclone({ bin, timeoutMs, maxBytes = MAX_FILE }: RcloneOptions) {
  const run = (args: string[], env: Record<string, string>, input?: Buffer | string): Promise<Buffer> =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, ['--quiet', ...args], { env: { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '/tmp', ...env }, stdio: ['pipe', 'pipe', 'ignore'] })
      const out: Buffer[] = []
      let size = 0
      // The run is over at the time or size limit, whether or not the process, or one it started, has let go of its pipes.
      const stop = (why: string) => {
        clearTimeout(timer)
        child.kill('SIGKILL')
        child.stdout.destroy()
        reject(new SafeError(`rclone ${args[0]} was stopped: ${why}.`))
      }
      const timer = setTimeout(() => stop(`it ran for more than ${Math.round(timeoutMs / 1000)} s`), timeoutMs)
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxBytes) return stop(`it printed more than ${maxBytes} bytes`)
        out.push(chunk)
      })
      // rclone's own messages are not kept: a remote's error can quote its configuration.
      child.on('error', (e) => {
        clearTimeout(timer)
        reject(new SafeError(`rclone could not start (${'code' in e ? String(e.code) : e.name}).`))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code === 0) resolve(Buffer.concat(out))
        else reject(new SafeError(`rclone ${args[0]} failed (exit ${code}).`))
      })
      child.stdin.on('error', () => {})
      child.stdin.end(input)
    })

  /** The environment of a crypt remote, `almirahsafe:`, over `remote`, under the backup password. */
  const safe = async (remote: string, password: string, more: Record<string, string> = {}) => {
    // Obscured as crypt needs it, by rclone itself, the password read from stdin.
    const obscured = (await run(['obscure', '-'], {}, password)).toString().trim()
    return { ...more, [`RCLONE_CONFIG_${SAFE.toUpperCase()}_TYPE`]: 'crypt', [`RCLONE_CONFIG_${SAFE.toUpperCase()}_REMOTE`]: remote, [`RCLONE_CONFIG_${SAFE.toUpperCase()}_PASSWORD`]: obscured }
  }

  return {
    run,
    /** A target as the server keeps it: its configuration, the folder on it, and the backup password. */
    // No config file is read for a target the server keeps: its configuration is all in the environment.
    target: (config: Record<string, string>, folder: string, password: string) =>
      safe(`${TARGET}:${folder}`, password, Object.fromEntries([['RCLONE_CONFIG', '/nonexistent/rclone.conf'], ...Object.entries(config).map(([key, value]) => [`RCLONE_CONFIG_${TARGET.toUpperCase()}_${key.toUpperCase()}`, value])])),
    /** A target as the operator names it for restore: a remote in their own rclone config file, else rclone's usual one (OPS-24). */
    operator: (remote: string, password: string, configFile?: string) => safe(remote, password, configFile ? { RCLONE_CONFIG: configFile } : {}),
  }
}

export type Rclone = ReturnType<typeof createRclone>
/** A path inside the crypt remote. */
export const inSafe = (path: string) => `${SAFE}:${path}`
