// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { Review } from '../review/Review'
import { SourcesReview } from './Sources'

// ADR 0013, review finding 8: an email from a Tracked sender whose sender Gmail could not confirm is read by nothing; its
// Member is told in words, and can dismiss it.

vi.mock('expo-router', () => ({ Link: ({ children }: { children: unknown }) => children }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('an email whose sender could not be confirmed says so, and can be dismissed', async () => {
  fakeFetch(async () => Response.json({ items: [{ id: 'u1', kind: 'sources.unverified' }] }))
  render(<Review views={{ sources: SourcesReview }} />)
  await settled()
  expect(screen.getByText('Almirah could not confirm who sent this email, so nothing was read from it. If it is genuine, check that the sender signs its mail, or enter what it says by hand.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy()
})
