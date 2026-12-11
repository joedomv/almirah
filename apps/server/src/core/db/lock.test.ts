import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { holdDataLock } from './lock.ts'

const folder = () => mkdtempSync(join(tmpdir(), 'almirah-lock-'))

test('one holder at a time: the server and a restore never share a data folder (review finding 3)', () => {
  const dataDir = folder()
  const restore = holdDataLock(dataDir, 'restore')
  expect(() => holdDataLock(dataDir, 'server')).toThrow('A restore is running on this data folder')
  restore.release()
  const server = holdDataLock(dataDir, 'server')
  expect(() => holdDataLock(dataDir, 'restore')).toThrow('The Almirah is running on this data folder')
  server.release()
})

test('a lock its holder stopped refreshing is taken over (review finding 3)', () => {
  const dataDir = folder()
  writeFileSync(join(dataDir, 'almirah.lock'), 'server made-up-crashed')
  const long = new Date(Date.now() - 10 * 60_000)
  utimesSync(join(dataDir, 'almirah.lock'), long, long)
  const taken = holdDataLock(dataDir, 'restore')
  expect(taken.held()).toBe(true)
  taken.release()
})

test('the server does not start while a restore holds its data folder (review finding 3)', () => {
  const dataDir = folder()
  const restore = holdDataLock(dataDir, 'restore')
  const run = spawnSync(process.execPath, [join(import.meta.dirname, '../../main.ts')], { encoding: 'utf8', env: { PATH: process.env.PATH, DATA_DIR: dataDir, KEYS_DIR: join(folder(), 'keys'), PORT: '0' }, timeout: 30_000 })
  restore.release()
  expect(run.status).toBe(1)
  expect(run.stderr).toContain('A restore is running on this data folder')
}, 40_000)

test('a server sent SIGTERM, as `docker stop` sends, finishes, closes its database and gives its lock up, so the next start or a restore need not wait (OPS-27)', async () => {
  const dataDir = folder()
  const server = spawn(process.execPath, [join(import.meta.dirname, '../../main.ts')], { env: { PATH: process.env.PATH, DATA_DIR: dataDir, KEYS_DIR: join(folder(), 'keys'), PORT: '0' } })
  let out = ''
  server.stdout.on('data', (chunk: Buffer) => void (out += String(chunk)))
  await vi.waitFor(() => expect(out).toContain('is listening'), { timeout: 30_000, interval: 100 })
  expect(existsSync(join(dataDir, 'almirah.lock'))).toBe(true)
  // Twice, as an impatient operator might: one shutdown, not two.
  server.kill('SIGTERM')
  server.kill('SIGTERM')
  const code = await new Promise((resolve) => server.once('exit', resolve))
  expect(code).toBe(0)
  expect(out.match(/Stopping:/g)).toHaveLength(1)
  expect(existsSync(join(dataDir, 'almirah.lock'))).toBe(false)
  const next = holdDataLock(dataDir, 'restore')
  next.release()
}, 40_000)
