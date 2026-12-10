// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { Spending } from './Spending'

// The Spending screen (TXN-31, APP-8, APP-10, APP-23).

const people = [
  { id: 'p1', name: 'Asha Example' },
  { id: 'p2', name: 'Ravi Example' },
]

/**
 * A made-up server: spending as asked for, by Account or by Spender, for a scope, in the month asked for or, left out, its
 * own this month (2026-11). Records each query. The month in `failMonth`, if asked for, fails.
 */
function server({ asVisibleToYou = false, unconverted = [] as object[], failMonth = '' } = {}) {
  const asked: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test')
    if (url.pathname === '/api/people') return Response.json({ people })
    asked.push(url.search)
    if (failMonth && url.searchParams.get('month') === failMonth) return Response.json({ error: 'made-up failure' }, { status: 500 })
    const month = url.searchParams.get('month') ?? '2026-11'
    const by = url.searchParams.get('by')
    const ravi = url.searchParams.get('persons') === 'p2'
    const groups = by === 'spender' ? [{ id: 'p2', name: 'Ravi Example', amountMinor: 45_000 }, ...(ravi ? [] : [{ id: 'p1', name: 'Asha Example', amountMinor: 20_000 }])] : [{ id: 'a1', name: 'Made-up savings', amountMinor: ravi ? 45_000 : 65_000 }]
    return Response.json({ month, from: `${month}-01`, to: `${month}-28`, currency: 'INR', totalMinor: ravi ? 45_000 : 65_000, groups, unconverted, asVisibleToYou }, init)
  })
  return asked
}

const rows = async () => {
  await settled()
  return screen.getAllByRole('listitem').map((row) => row.textContent)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test("the month's spending, by Account, for the Household: the server says which month this is (TXN-31, finding 11)", async () => {
  const asked = server()
  render(<Spending />)
  expect(await rows()).toEqual(['Made-up savings: INR 650.00'])
  expect(screen.getByText('Spent in 2026-11: INR 650.00')).toBeTruthy()
  expect(asked).toEqual(['?by=account'])
  expect(screen.queryByText('As visible to you')).toBeNull()
})

test('a Person chip narrows it to what they spent, and By Spender groups it by who spent it (APP-8, TXN-31)', async () => {
  const asked = server()
  render(<Spending />)
  await rows()
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Whose spending' })).getByRole('radio', { name: 'Ravi Example' }))
  await settled()
  expect(screen.getByText('Spent in 2026-11: INR 450.00')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'By Spender' }))
  await settled()
  expect(screen.getByText('Ravi Example: INR 450.00')).toBeTruthy()
  expect(asked.at(-1)).toBe('?by=spender&persons=p2')
})

test('the previous and next month are one press away, counted from the month the server gave', async () => {
  const asked = server()
  render(<Spending />)
  await rows()
  fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
  await settled()
  expect(screen.getByText('Spent in 2026-10: INR 650.00')).toBeTruthy()
  expect(asked.at(-1)).toBe('?month=2026-10&by=account')
})

test('a total is shown only for what is chosen: while another loads, or when it fails, the last one is gone (finding 12)', async () => {
  const asked = server({ failMonth: '2026-10' })
  render(<Spending />)
  await settled()
  screen.getByText('Spent in 2026-11: INR 650.00')
  fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
  expect(screen.queryByText('Spent in 2026-11: INR 650.00')).toBeNull()
  await settled()
  expect(asked.at(-1)).toBe('?month=2026-10&by=account')
  expect(screen.getByText(/Spending could not be loaded\./)).toBeTruthy()
  expect(screen.queryByText(/^Spent in/)).toBeNull()
  expect(screen.queryAllByRole('listitem')).toEqual([])
})

test('a total that leaves something out says so in words, and so does an amount with no exchange rate yet (APP-10, TXN-30)', async () => {
  server({ asVisibleToYou: true, unconverted: [{ currency: 'USD', amountMinor: 1_250 }] })
  render(<Spending />)
  await settled()
  expect(screen.getByText('As visible to you')).toBeTruthy()
  expect(screen.getByText('Not in the total, as there is no exchange rate for its day yet: USD 12.50')).toBeTruthy()
})
