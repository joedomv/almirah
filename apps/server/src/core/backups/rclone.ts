import { spawn } from 'node:child_process'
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

/**
 * A target's rclone configuration, as `rclone config` writes one remote: `key = value` lines, a `[name]` header and
 * comments allowed. Undefined when it is not one. It is a secret (it holds tokens), so the error never quotes it.
 */
export function parseConfig(text: string): Record<string, string> | undefined {
  const config: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';') || /^\[[^\]]+\]$/.test(line)) continue
    const pair = /^([a-z0-9_]+)\s*=\s*(.*)$/i.exec(line)
    if (!pair) return undefined
    config[pair[1]!.toLowerCase()] = pair[2]!
  }
  // The crypt layer is ours: a target that is itself crypt would hide what the backup password protects.
  return config.type && config.type !== 'crypt' ? config : undefined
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
