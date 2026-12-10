import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { checkTarget, createRclone } from './rclone.ts'

/** A stand-in rclone: a shell script with this body. */
function fakeRclone(body: string) {
  const file = join(mkdtempSync(join(tmpdir(), 'almirah-rclone-')), 'rclone')
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
  return file
}

test('an rclone run that prints more than the limit is stopped and refused, never kept whole in memory (review finding 11)', async () => {
  const rclone = createRclone({ bin: fakeRclone('head -c 5000000 /dev/zero'), timeoutMs: 10_000, maxBytes: 1_000_000 })
  await expect(rclone.run(['cat', 'almirahsafe:documents/made-up'], {})).rejects.toThrow('more than')
  const small = createRclone({ bin: fakeRclone('printf made-up'), timeoutMs: 10_000, maxBytes: 1_000_000 })
  expect((await small.run(['cat', 'almirahsafe:documents/made-up'], {})).toString()).toBe('made-up')
})

describe('a pasted target is checked before it is kept or used (review finding 1, OPS-14)', () => {
  const root = mkdtempSync(join(tmpdir(), 'almirah-host-'))
  const dirs = { dataDir: join(root, 'data'), keysDir: join(root, 'keys') }
  mkdirSync(dirs.dataDir)
  mkdirSync(dirs.keysDir)
  const outside = join(root, 'usb-disk')
  const refused = (config: string, folder = 'almirah') => {
    const checked = checkTarget(config, folder, dirs)
    return 'error' in checked ? checked.error : undefined
  }

  test('the accepted backends pass, credentials pasted inline', () => {
    expect(checkTarget('[gdrive]\ntype = drive\nscope = drive.file\ntoken = {"access_token":"made-up"}', 'almirah', dirs)).toEqual({ config: { type: 'drive', scope: 'drive.file', token: '{"access_token":"made-up"}' } })
    for (const type of ['s3', 'b2', 'dropbox', 'onedrive', 'webdav']) expect(refused(`type = ${type}`)).toBeUndefined()
    expect(refused('type = local', outside)).toBeUndefined()
  })
  test.each(['crypt', 'alias', 'union', 'combine', 'chunker', 'compress', 'hasher', 'sftp', 'ftp', 'made-up'])('a %s backend is refused, naming the accepted ones', (type) => {
    expect(refused(`type = ${type}`)).toBe('Only these kinds of target can be added: drive, s3, b2, dropbox, onedrive, webdav, local.')
  })
  test.each([
    ['a command to run', 'type = webdav\nbearer_token_command = touch /tmp/made-up'],
    ['a command to run, in capitals', 'type = webdav\nBEARER_TOKEN_COMMAND = touch /tmp/made-up'],
    ['a file to read', 'type = drive\nservice_account_file = /keys/master.key'],
    ['a key file', 'type = s3\nkey_file = /keys/master.key'],
    ['an ssh command', 'type = local\nssh = sh -c made-up'],
    ['credentials read from the server', 'type = s3\nenv_auth = true'],
  ])('%s is refused', (_what, config) => {
    expect(refused(config, outside)).toMatch(/cannot be used: paste credentials as rclone config writes them/)
  })
  test.each([
    ['a second section', 'type = drive\n[other]\ntype = alias'],
    ['a control character', 'type = drive\ntoken = made-up\u0000more'],
    ['an escape character', 'type = drive\ntoken = made-up\u001b[0m'],
    ['a line that is not a setting', 'type = drive\nmade-up words'],
    ['no type', 'scope = drive'],
  ])('%s is refused', (_what, config) => {
    expect(refused(config)).toBeDefined()
  })
  test('a folder with a control character is refused', () => {
    expect(refused('type = drive', 'almirah\nmade-up')).toBeDefined()
  })
  test.each([
    ['relative', 'usb-disk'],
    ['the data folder', join(root, 'data')],
    ['inside the data folder', join(root, 'data', 'documents')],
    ['inside the keys folder', join(root, 'keys', 'made-up')],
    ['holding both', root],
  ])('a local folder that is %s is refused', (_what, folder) => {
    expect(refused('type = local', folder)).toBeDefined()
  })
  test('a local folder reached through a link into the data folder is refused', () => {
    const link = join(root, 'link-to-data')
    symlinkSync(dirs.dataDir, link)
    expect(refused('type = local', join(link, 'backups'))).toBeDefined()
  })
})
