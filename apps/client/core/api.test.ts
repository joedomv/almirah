// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { acceptInvite, setUp } from './api'

afterEach(() => vi.unstubAllGlobals())

// The server takes the request, then the connection drops before the device signs in.
function createdThenLost(path: string, status: number) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    if (String(input instanceof Request ? input.url : input).endsWith(path)) return Response.json({ ok: true }, { status })
    throw new TypeError('Failed to fetch')
  })
}

test('when setup worked but signing in then fails, the device moves on to sign-in instead of offering setup again (HH-6)', async () => {
  createdThenLost('/setup', 201)
  const fields = { almirahName: 'The Example Family', homeCurrency: 'INR', name: 'Asha Example', email: 'asha@example.test', password: 'made-up horse battery' }
  expect(await setUp('0123abcd', fields)).toBeNull()
})

test('when joining worked but signing in then fails, the device moves on to sign-in instead of offering the invite again (HH-15)', async () => {
  createdThenLost('/api/invites/accept', 201)
  expect(await acceptInvite('0123abcd', { name: 'Ravi Example', email: 'ravi@example.test', password: 'made-up correct staple' })).toBeNull()
})
