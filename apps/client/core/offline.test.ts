// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { fakeFetch } from '../test-support'
import { api, dropCopy, me, offline } from './api'

// APP-19, APP-20, APP-22: the read-only copy the api client keeps of the answers it loaded, served only when the server
// cannot be reached. Every value here is made up.

const asha = { member: { name: 'Asha Example', email: 'asha@example.test', role: 'full', personId: 'p-asha', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
const unreachable = () => Promise.reject(new TypeError('Failed to fetch'))
const pathOf = (input: RequestInfo | URL) => new URL(String(input instanceof Request ? input.url : input), 'http://almirah.example.test').pathname

/** A made-up server that answers these paths, and nothing else. */
const serving = (answers: Record<string, () => Response>) =>
  fakeFetch(async (input) => {
    const answer = answers[pathOf(input)]
    return answer ? answer() : Response.json({ error: 'Not found' }, { status: 404 })
  })

beforeEach(() => dropCopy())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('with the server unreachable, the last answer it gave is served, and the app is offline with when it was last updated (APP-19)', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-04T09:00:00Z') })
  serving({ '/api/me': () => Response.json(asha) })
  expect(await me()).toEqual(asha)
  expect(offline()).toBeNull()

  vi.setSystemTime(new Date('2026-03-04T12:00:00Z'))
  fakeFetch(unreachable)
  expect(await me()).toEqual(asha)
  expect(offline()).toEqual({ updated: new Date('2026-03-04T09:00:00Z').getTime() })
})

test('a 401, 403 or 5xx is passed on, never answered from the copy, and a 401 erases the copy (APP-22)', async () => {
  serving({ '/api/me': () => Response.json(asha), '/api/status': () => Response.json({ jobsRunning: true }) })
  await me()
  await api().api.status.$get()

  // A role lowered: Status is refused, and what was kept for it goes.
  serving({ '/api/me': () => Response.json(asha), '/api/status': () => Response.json({ error: 'Full Members only' }, { status: 403 }) })
  expect((await api().api.status.$get()).status).toBe(403)
  serving({ '/api/me': () => Response.json({ error: 'Server trouble' }, { status: 500 }) })
  expect((await api().api.me.$get()).status).toBe(500)
  fakeFetch(unreachable)
  await expect(api().api.status.$get()).rejects.toThrow()
  expect(await me()).toEqual(asha)

  // A revoked device: the server answers 401, and nothing is left to serve.
  serving({ '/api/me': () => Response.json({ error: 'Not signed in' }, { status: 401 }) })
  expect(await me()).toBeNull()
  fakeFetch(unreachable)
  await expect(me()).rejects.toThrow()
  expect(offline()).toBeNull()
})
