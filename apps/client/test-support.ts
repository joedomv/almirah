import { act } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// The requests the current fake has not answered yet, each with its method and URL. Every `fakeFetch` has its own, so
// a wrapper left from an earlier fake or test never adds to it; each test starts with none.
let unanswered = new Map<Promise<unknown>, string>()
afterEach(() => {
  unanswered = new Map()
})

// A stuck wait fails with this long left of Vitest's 5 s test timeout, naming what is unanswered.
const STUCK_MS = 3000

/** Stands in for the server, like `vi.stubGlobal('fetch', answer)`, and lets `settled()` wait for its answers. */
export function fakeFetch(answer: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): void {
  const mine = new Map<Promise<unknown>, string>()
  unanswered = mine
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : undefined
    const answered = answer(input, init)
    const gone = () => void mine.delete(answered)
    mine.set(answered, `${init?.method ?? request?.method ?? 'GET'} ${request?.url ?? String(input)}`)
    answered.then(gone, gone)
    return answered
  })
}

/**
 * Waits until every request already made through `fakeFetch`, and every request and render those answers lead to (a
 * change, then a reload), is done, and the screen shows it. With stand-in calls instead of fetch, it waits for their
 * promises in the same way. It never waits a set time, so a slow machine only makes it slower.
 *
 * It does not cover work behind a timer or a debounce, nor a request not started yet: before checking that something
 * is absent, first make sure the request it depends on was made and answered.
 */
export async function settled(): Promise<void> {
  do {
    await act(async () => {
      let stuck: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.allSettled(unanswered.keys()),
        new Promise((_, reject) => {
          stuck = setTimeout(() => reject(new Error(`settled(): the made-up server never answered: ${[...unanswered.values()].join(', ')}`)), STUCK_MS)
        }),
      ]).finally(() => clearTimeout(stuck))
      // Not a delay: a task runs only after every promise the answers started has run, such as reading their JSON.
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  } while (unanswered.size > 0)
}
