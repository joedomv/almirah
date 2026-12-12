// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { Investments } from './Investments'

// Finance → Investments: Holdings by asset class (HLD-2, HLD-4, HLD-30, APP-10, APP-23).

// HLD-17: a cost with no value to set it against (returns.test.tsx has the rest).
const returns = { units: 'statement', cost: { minor: 100_000, unknownUnits: null }, gain: { not: 'It has no value to set its cost against.' }, xirr: { not: 'It has no value to set its cost against.' }, opening: null, derived: false }
const holding = { id: 'h1', name: 'MADE-UP INDUSTRIES LIMITED', isin: 'INE9MU101018', units: '150.000', folio: null, account: 'EXAMPLE BROKING LIMITED demat', onDate: '2026-10-31', valueMinor: 18_517_500, valuedOn: '2026-10-31', tag: 'from-statement', statementValueMinor: 18_517_500, investedMinor: null, currency: 'INR', returns }
const fund = { id: 'h2', name: 'Made-up Flexi Cap Fund - Direct Plan - Growth', isin: 'INF9MU201CD3', units: '523.456', folio: '1234567/89', account: 'Mutual funds', onDate: '2026-10-31', valueMinor: 5_169_913, valuedOn: '2026-10-31', tag: 'from-statement', statementValueMinor: 5_169_913, investedMinor: 4_321_000, currency: 'INR', returns }

function server(answer: () => Response) {
  const asked: string[] = []
  fakeFetch(async (input: RequestInfo | URL) => {
    asked.push(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test').pathname)
    return answer()
  })
  return asked
}

vi.mock('expo-router', () => ({
  // The href as a path, so a test can read where a link goes.
  Link: ({ href, children, accessibilityLabel }: any) => (
    <a href={typeof href === 'string' ? href : `${href.pathname}?${new URLSearchParams(href.params)}`} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('each asset class is a labelled list with its total; each Holding says its units, Account, folio and the value its statement gives, as of its date (HLD-2, HLD-30)', async () => {
  const asked = server(() =>
    Response.json({
      onDate: null,
      currency: 'INR',
      stale: 0,
      unvalued: 0,
      groups: [
        { assetClass: 'equity', valueMinor: 18_517_500, holdings: [holding] },
        { assetClass: 'mutual_fund', valueMinor: 5_169_913, holdings: [fund] },
      ],
      asVisibleToYou: false,
    }),
  )
  render(<Investments />)
  await settled()
  // The Accounts too: an opening position of US stocks is offered on a US stocks Account (HLD-7).
  expect(asked.sort()).toEqual(['/api/finance/accounts', '/api/finance/holdings'])
  expect(screen.getByText('Shares: INR 1,85,175.00')).toBeTruthy()
  expect(within(screen.getByRole('list', { name: 'Shares' })).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'MADE-UP INDUSTRIES LIMITED: 150.000 units in EXAMPLE BROKING LIMITED demat. INR 1,85,175.00, valued from the statement of 2026-10-31. Cost: INR 1,000.00.Ask about this',
  ])
  expect(within(screen.getByRole('list', { name: 'Funds and ETFs' })).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'Made-up Flexi Cap Fund - Direct Plan - Growth: 523.456 units in Mutual funds, folio 1234567/89. INR 51,699.13, valued from the statement of 2026-10-31. Invested: INR 43,210.00. Cost: INR 1,000.00.Ask about this',
  ])
  expect(screen.queryByText('As visible to you')).toBeNull()
})

test('a Holding at the day\'s price says its day; one without a current price says its value is old; one not valued says it is left out; the page counts those without a current price (HLD-13, HLD-29, HLD-30, APP-23)', async () => {
  server(() =>
    Response.json({
      onDate: null,
      currency: 'INR',
      stale: 1,
      unvalued: 1,
      groups: [
        {
          assetClass: 'equity',
          valueMinor: 18_600_000 + 50_000,
          holdings: [
            { ...holding, valueMinor: 18_600_000, valuedOn: '2026-12-09', tag: null },
            { ...holding, id: 'h3', name: 'MADE-UP FOODS LIMITED', units: '10', valueMinor: 50_000, valuedOn: '2026-12-04', tag: 'no-current-price' },
            { ...holding, id: 'h4', name: 'MADE-UP UNVALUED LIMITED', units: '5', valueMinor: null, valuedOn: null, tag: 'not-valued', statementValueMinor: null },
            { ...holding, id: 'h5', name: 'MADE-UP HUGE LIMITED', units: '5', valueMinor: null, valuedOn: null, tag: 'too-large' },
          ],
        },
      ],
      asVisibleToYou: false,
    }),
  )
  render(<Investments />)
  await settled()
  expect(screen.getByText('Includes 1 holding without a current price.')).toBeTruthy()
  expect(within(screen.getByRole('list', { name: 'Shares' })).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'MADE-UP INDUSTRIES LIMITED: 150.000 units in EXAMPLE BROKING LIMITED demat. INR 1,86,000.00, at the price of 2026-12-09. Cost: INR 1,000.00.Ask about this',
    'MADE-UP FOODS LIMITED: 10 units in EXAMPLE BROKING LIMITED demat. No current price: INR 500.00 is its last known value, at the price of 2026-12-04, which is old. Cost: INR 1,000.00.Ask about this',
    'MADE-UP UNVALUED LIMITED: 5 units in EXAMPLE BROKING LIMITED demat. Not valued: left out of the totals. Cost: INR 1,000.00.Ask about this',
    'MADE-UP HUGE LIMITED: 5 units in EXAMPLE BROKING LIMITED demat. Too large to value exactly: left out of the totals. Cost: INR 1,000.00.Ask about this',
  ])
})

test('with no Holdings it says how they arrive, and a total that leaves something out says "As visible to you" (APP-10)', async () => {
  server(() => Response.json({ onDate: null, currency: 'INR', stale: 0, unvalued: 0, groups: [], asVisibleToYou: true }))
  render(<Investments />)
  await settled()
  expect(screen.getByText('No Holdings yet. They come from a depository CAS: upload one in Manage → Documents, or let Gmail bring it.')).toBeTruthy()
  expect(screen.getByText('As visible to you')).toBeTruthy()
})

test('a failure is said in words (APP-23)', async () => {
  server(() => Response.json({ error: 'made-up' }, { status: 500 }))
  render(<Investments />)
  await settled()
  expect(screen.getByText(/The Holdings could not be loaded\./)).toBeTruthy()
})

test('while the Holdings load, it says so in words (#56 review finding 14)', async () => {
  server(() => Response.json({ onDate: null, groups: [], asVisibleToYou: false }))
  render(<Investments />)
  expect(screen.getByText('Loading Holdings…')).toBeTruthy()
  await settled()
  expect(screen.queryByText('Loading Holdings…')).toBeNull()
})

test('each Holding offers "Ask about this", opening Ask on that Holding (ASK-2)', async () => {
  server(() => Response.json({ onDate: null, currency: 'INR', stale: 0, unvalued: 0, groups: [{ assetClass: 'equity', valueMinor: 18_517_500, holdings: [holding] }], asVisibleToYou: false }))
  render(<Investments />)
  await settled()
  expect(screen.getByRole('link', { name: 'Ask about MADE-UP INDUSTRIES LIMITED' }).getAttribute('href')).toBe('/ask?table=holding&id=h1')
})
