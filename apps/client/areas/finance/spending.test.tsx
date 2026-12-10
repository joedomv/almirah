// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { Spending } from './Spending'

// The Spending screen (TXN-31, APP-8, APP-10, APP-23).

const people = [
  { id: 'p1', name: 'Asha Example' },
  { id: 'p2', name: 'Ravi Example' },
]

/** A made-up server: spending as asked for, by Account or by Spender, and for a scope. Records each query. */
function server({ asVisibleToYou = false, unconverted = [] as object[] } = {}) {
  const asked: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test')
    if (url.pathname === '/api/people') return Response.json({ people })
    asked.push(url.search)
    const by = url.searchParams.get('by')
    const ravi = url.searchParams.get('persons') === 'p2'
    const groups = by === 'spender' ? [{ id: 'p2', name: 'Ravi Example', amountMinor: 45_000 }, ...(ravi ? [] : [{ id: 'p1', name: 'Asha Example', amountMinor: 20_000 }])] : [{ id: 'a1', name: 'Made-up savings', amountMinor: ravi ? 45_000 : 65_000 }]
    return Response.json({ currency: 'INR', totalMinor: ravi ? 45_000 : 65_000, groups, unconverted, asVisibleToYou }, init)
  })
  return asked
}

const rows = async () => (await screen.findAllByRole('listitem')).map((row) => row.textContent)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test("a month's spending, by Account, for the Household (TXN-31)", async () => {
  const asked = server()
  render(<Spending month="2026-11" />)
  expect(await rows()).toEqual(['Made-up savings: INR 650.00'])
  expect(screen.getByText('Spent in 2026-11: INR 650.00')).toBeTruthy()
  expect(asked).toEqual(['?from=2026-11-01&to=2026-11-30&by=account'])
  expect(screen.queryByText('As visible to you')).toBeNull()
})

test('a Person chip narrows it to what they spent, and By Spender groups it by who spent it (APP-8, TXN-31)', async () => {
  const asked = server()
  render(<Spending month="2026-11" />)
  await rows()
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Whose spending' })).getByRole('radio', { name: 'Ravi Example' }))
  expect(await screen.findByText('Spent in 2026-11: INR 450.00')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'By Spender' }))
  expect(await screen.findByText('Ravi Example: INR 450.00')).toBeTruthy()
  expect(asked.at(-1)).toBe('?from=2026-11-01&to=2026-11-30&by=spender&persons=p2')
})

test('the previous and next month are one press away', async () => {
  const asked = server()
  render(<Spending month="2026-01" />)
  await rows()
  fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
  expect(await screen.findByText('Spent in 2025-12: INR 650.00')).toBeTruthy()
  expect(asked.at(-1)).toBe('?from=2025-12-01&to=2025-12-31&by=account')
})

test('a total that leaves something out says so in words, and so does an amount with no exchange rate yet (APP-10, TXN-30)', async () => {
  server({ asVisibleToYou: true, unconverted: [{ currency: 'USD', amountMinor: 1_250 }] })
  render(<Spending month="2026-11" />)
  expect(await screen.findByText('As visible to you')).toBeTruthy()
  expect(screen.getByText('Not in the total, as there is no exchange rate for its day yet: USD 12.50')).toBeTruthy()
})
