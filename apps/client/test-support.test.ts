import { expect, test } from 'vitest'
import { strayRequests, unknownRequest } from './test-support'

test('a made-up server refuses a request it does not know, and names it so the test fails (final review, health 9)', async () => {
  const res = unknownRequest(new Request('http://almirah.test/api/finance/acounts', { method: 'POST' }))
  expect(res.status).toBe(404)
  expect(strayRequests()).toEqual(['POST /api/finance/acounts'])
  // Read once: the next test starts with none.
  expect(strayRequests()).toEqual([])
})
