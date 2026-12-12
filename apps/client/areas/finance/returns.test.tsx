// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { Investments } from './Investments'
import { FinanceReview } from './ReviewItem'

// HLD-17: each Holding's cost and return in words, a Member's cost for units held before; HLD-7: which ticker a company is.

vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: any) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

const base = { isin: null, folio: null, account: 'Made-up account', onDate: '2026-10-31', valuedOn: '2026-10-31', tag: 'from-statement', statementValueMinor: null, investedMinor: null, currency: 'INR' }
const complete = { ...base, id: 'h1', name: 'MADE-UP INDUSTRIES LIMITED', units: '150.000', valueMinor: 5_169_913, returns: { units: 'statement', cost: { minor: 4_700_000, unknownUnits: null }, gain: { minor: 469_913 }, xirr: { rate: 0.0999815, excluding: null }, opening: { units: '140', before: '2026-10-05' }, derived: false } }
const partial = { ...base, id: 'h2', name: 'Made-up Flexi Cap Fund', units: '523.456', valueMinor: 5_169_913, returns: { units: 'statement', cost: { minor: 500_000, unknownUnits: '472.825' }, gain: { not: 'Cost not known for 472.825 units, so no gain is shown.' }, xirr: { not: 'Cost not known for 472.825 units, so no return is shown.' }, opening: { units: '472.825', before: '2026-10-05' }, derived: false } }
const unsolved = { ...base, id: 'h3', name: 'MADE-UP FOODS LIMITED', units: '10', valueMinor: 1_000, returns: { units: 'statement', cost: { minor: 900, unknownUnits: null }, gain: { minor: 100 }, xirr: { not: 'Money went in and out more than once, so more than one rate can fit; none is shown.' }, opening: null, derived: false } }
const emailed = { ...base, id: 'h4', name: 'MUPX', units: '0.112947', onDate: '2026-03-02', valueMinor: 19_653, currency: 'USD', returns: { units: 'unchecked', cost: { minor: 200_000, unknownUnits: null }, gain: { minor: -180_347 }, xirr: { not: 'Not shown until the units are confirmed.' }, opening: null, derived: true } }
const confirmed = { ...emailed, id: 'h5', name: 'MUCF', returns: { ...emailed.returns, units: 'confirmed', xirr: { rate: -0.953, excluding: 'dividends kept on the Account' } } }
const disputed = { ...emailed, id: 'h7', name: 'MUDS', returns: { ...emailed.returns, disagreesSince: '2026-03-04', xirr: { not: 'INDmoney disagrees with these units since 2026-03-04.' } } }
const gap = { ...base, id: 'h6', name: 'MADE-UP GAP LIMITED', units: '5', valueMinor: 1_000, returns: { units: 'statement', cost: { not: 'No statement was read for 2026-11-01 to 2026-11-30, so its cost and return are not worked out.' }, gain: { not: 'No statement was read for 2026-11-01 to 2026-11-30, so its cost and return are not worked out.' }, xirr: { not: 'No statement was read for 2026-11-01 to 2026-11-30, so its cost and return are not worked out.' }, opening: null, derived: false } }

function server(accounts: object[] = []) {
  const sent: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    if (request.method !== 'GET') {
      if (request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
      sent.push(`${request.method} ${url.pathname} ${await request.text()}`)
      return url.pathname.endsWith('/cost') || url.pathname.endsWith('/confirm') ? new Response(null, { status: 204 }) : url.pathname.endsWith('/opening') ? Response.json({ id: 'o1' }, { status: 201 }) : Response.json({ outcome: 'merged' })
    }
    if (url.pathname === '/api/finance/holdings') return Response.json({ onDate: null, currency: 'INR', stale: 0, unvalued: 0, unchecked: 1, groups: [{ assetClass: 'equity', valueMinor: 1, holdings: [complete, partial, unsolved, emailed, confirmed, gap, disputed] }], asVisibleToYou: false })
    if (url.pathname === '/api/finance/accounts') return Response.json({ accounts })
    if (url.pathname === '/api/finance/investments/review/r1') return Response.json({ id: 'r1', kind: 'finance.us-ticker', company: 'Made-up Robotics Inc', units: '0.134005', amountMinor: 2513, currency: 'USD', account: null })
    if (url.pathname === '/api/finance/investments/review/r3') return Response.json({ id: 'r3', kind: 'finance.us-shared', company: 'MUPX', units: '0.112947', amountMinor: 200_000, currency: 'INR', account: { id: 'a7', name: 'Made-up shared US account' } })
    return Response.json({ error: 'no' }, { status: 404 })
  })
  return sent
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('each Holding says its cost, gain and XIRR in words; units of no known cost are counted and no return is shown for them (HLD-17, APP-23)', async () => {
  server()
  render(<Investments />)
  await settled()
  const rows = within(screen.getByRole('list', { name: 'Shares' })).getAllByRole('listitem').map((row) => row.textContent)
  expect(rows[0]).toContain('Cost: INR 47,000.00. Gain: INR 4,699.13, unrealised. XIRR: 10.00% a year.')
  expect(rows[1]).toContain('Cost not known for 472.825 units (INR 5,000.00 for the rest), so no return is shown.')
  expect(rows[2]).toContain('Cost: INR 9.00. Gain: INR 1.00, unrealised. XIRR: Money went in and out more than once, so more than one rate can fit; none is shown.')
  // Review findings 3, 14: worked out from emails, said so; its gain from recorded trades; no XIRR until confirmed.
  expect(rows[3]).toContain('Worked out from emails; not checked. Cost: INR 2,000.00. Gain: -INR 1,803.47, unrealised, from recorded trades. XIRR: Not shown until the units are confirmed.')
  expect(rows[3]).toContain('Its dollar cost is worked out from the rupees paid, at each day\'s rate.')
  expect(rows[4]).toContain('XIRR, excluding dividends kept on the Account: -95.30% a year.')
  expect(rows[5]).toContain('No statement was read for 2026-11-01 to 2026-11-30, so its cost and return are not worked out.')
  expect(rows[5]).not.toContain('Cost:')
  expect(screen.getByText('Includes 1 holding worked out from emails; not checked.')).toBeTruthy()
})

test('a Member gives the cost of exactly the lot held before the first Transaction, in the Holding\'s currency, on a day no later than it (review finding 5)', async () => {
  const sent = server()
  render(<Investments />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Give the cost of the 472.825 units of Made-up Flexi Cap Fund held before 2026-10-05' }))
  fireEvent.change(screen.getByLabelText('Cost of the 472.825 units held before 2026-10-05, in INR'), { target: { value: '42,000' } })
  fireEvent.change(screen.getByLabelText('Bought on, as YYYY-MM-DD, no later than 2026-10-05'), { target: { value: '2026-10-05' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save the cost' }))
  await settled()
  expect(sent).toEqual(['PUT /api/finance/holdings/h2/cost {"units":"472.825","onDate":"2026-10-05","amountMinor":4200000}'])
})

test('units worked out from emails are confirmed with one plain control that shows them (review finding 3)', async () => {
  const sent = server()
  render(<Investments />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'These 0.112947 units of MUPX are right as of 2026-03-02' }))
  await settled()
  expect(sent).toEqual(['POST /api/finance/holdings/h4/confirm {"units":"0.112947","onDate":"2026-03-02"}'])
})

test('a buy naming a company asks for its ticker, says it is never guessed, and saves the answer (HLD-7)', async () => {
  const sent = server()
  const decided = vi.fn()
  render(<FinanceReview item={{ id: 'r1', kind: 'finance.us-ticker' }} onDecided={decided} />)
  await settled()
  expect(screen.getByText('A US stock buy names Made-up Robotics Inc: 0.134005 shares for USD 25.13. Which ticker is it? Your answer is kept for that name, so its later buys go by themselves; a ticker is never guessed from a name.')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Ticker of Made-up Robotics Inc'), { target: { value: 'murb' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save the ticker' }))
  await settled()
  expect(sent).toEqual(['POST /api/finance/investments/review/r1 {"ticker":"MURB"}'])
  expect(decided).toHaveBeenCalled()
})

test('a trade that would go on an Account others see asks before placing it there (review finding 1)', async () => {
  const sent = server()
  render(<FinanceReview item={{ id: 'r3', kind: 'finance.us-shared' }} onDecided={() => undefined} />)
  await settled()
  expect(screen.getByText('A US stock email of yours would go on Made-up shared US account, which others see, so nothing was placed. Placing it there shows it to everyone who sees that Account.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Place it on Made-up shared US account' }))
  await settled()
  expect(sent).toEqual(['POST /api/finance/investments/review/r3 {"place":true}'])
})

test('the US stock items that only tell say what happened in words', async () => {
  server()
  render(<FinanceReview item={{ id: 'r2', kind: 'finance.us-deposit' }} onDecided={() => undefined} />)
  await settled()
  expect(screen.getByText(/A deposit to your US stocks Account names a savings payment that was not found/)).toBeTruthy()
})

test('on a US stocks Account, what was held before the emails is entered by hand, its cost optional (HLD-7)', async () => {
  const sent = server([{ id: 'a9', name: 'INDmoney US stocks', kind: 'investment', currency: 'USD' }, { id: 'a1', name: 'Made-up demat', kind: 'investment', currency: 'INR' }])
  render(<Investments />)
  await settled()
  expect(screen.getByRole('heading', { name: 'US stocks held before, in INDmoney US stocks' })).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Ticker'), { target: { value: 'mupx' } })
  fireEvent.change(screen.getByLabelText('Number of shares'), { target: { value: '1.5' } })
  fireEvent.change(screen.getByLabelText('Held on, as YYYY-MM-DD'), { target: { value: '2026-01-15' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add the opening position' }))
  await settled()
  expect(sent).toEqual(['POST /api/finance/holdings/opening {"accountId":"a9","ticker":"MUPX","units":"1.5","onDate":"2026-01-15","amountMinor":null}'])
})

test('with no US stocks Account, no opening position is offered', async () => {
  server()
  render(<Investments />)
  await settled()
  expect(screen.queryByRole('button', { name: 'Add the opening position' })).toBeNull()
})

test('units INDmoney disagrees with say so, with the day, and show no XIRR (#59 review finding 10)', async () => {
  server()
  render(<Investments />)
  await settled()
  const rows = within(screen.getByRole('list', { name: 'Shares' })).getAllByRole('listitem').map((row) => row.textContent)
  const row = rows.find((text) => text?.startsWith('MUDS'))!
  expect(row).toContain('Worked out from emails; INDmoney disagrees since 2026-03-04.')
  expect(row).toContain('XIRR: INDmoney disagrees with these units since 2026-03-04.')
  expect(row).not.toContain('not checked.')
})
