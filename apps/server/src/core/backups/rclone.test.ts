import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { createRclone } from './rclone.ts'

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
