import { act } from '@testing-library/react'
import { vi } from 'vitest'

// Answers the made-up server has not given yet.
let unanswered = new Set<Promise<unknown>>()

/** Stands in for the server, like `vi.stubGlobal('fetch', answer)`, and lets `settled()` wait for its answers. */
export function fakeFetch(answer: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): void {
  unanswered = new Set()
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const answered = answer(input, init)
    const gone = () => void unanswered.delete(answered)
    unanswered.add(answered)
    answered.then(gone, gone)
    return answered
  })
}

/**
 * Waits until the made-up server has answered every request and the screen shows the answers. It waits for the
 * answers themselves, never for a set time, so a slow machine only makes it slower. An answer can start another
 * request (a change, then a reload), so it waits again until none is left.
 */
export async function settled(): Promise<void> {
  do {
    await act(async () => {
      await Promise.allSettled(unanswered)
      // Not a delay: a task runs only after every promise the answers started has run, such as reading their JSON.
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  } while (unanswered.size > 0)
}
