import { expect, test } from 'vitest'
import { startSignedIn } from '../../server/src/test-support.ts'
import { KEPT_READS, NEVER_KEPT } from './copy'

// #63 review finding 9: each read the Offline copy may keep is named, and every other is named as never kept, so a new
// GET route cannot reach a phone by being forgotten.
test('every GET route the server has is either a kept read or never kept, and no route is both', async () => {
  const { app } = await startSignedIn()
  const reads = [...new Set(app.routes.filter((route) => route.method === 'GET').map((route) => route.path))]
  const unnamed = reads.filter((path) => !KEPT_READS.has(path) && !(path in NEVER_KEPT))
  expect(unnamed).toEqual([])
  expect([...KEPT_READS].filter((path) => path in NEVER_KEPT)).toEqual([])
  expect([...KEPT_READS].filter((path) => !reads.includes(path))).toEqual([])
})
