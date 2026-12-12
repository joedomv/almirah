// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { PriceFeedNotice } from './PriceFeedNotice'

// HLD-31: a market data feed that has failed on three days in a row, said in words to every Full Member.

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('each feed failing for three days is said in words, with since when and what it means for values', async () => {
  fakeFetch(async () => Response.json({ failing: [{ feed: 'nse', words: 'NSE\'s daily prices', since: '2026-12-08' }] }))
  render(<PriceFeedNotice />)
  await settled()
  expect(within(screen.getByRole('list', { name: 'Market data feeds failing' })).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    'NSE\'s daily prices could not be fetched since 2026-12-08. Holdings it prices keep their last value and are marked as having no current price.',
  ])
})

test('nothing is shown while every feed answers', async () => {
  fakeFetch(async () => Response.json({ failing: [] }))
  const { container } = render(<PriceFeedNotice />)
  await settled()
  expect(container.textContent).toBe('')
})
