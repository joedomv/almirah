// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { SessionProvider } from '../../core/shell/session'
import { Account } from './Account'

vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: any) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

const me = { member: { name: 'Asha Example', email: 'asha@example.test', role: 'full', personId: 'p1', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
const base = { institution: null, currency: 'INR', ownerId: 'p1', private: false, inTotals: true, identifiers: [], statementsAlways: [], lastAlertOn: null, alertsMissing: false }
const loan = { ...base, id: 'a1', name: 'Made-up home loan', kind: 'overdraft_loan', balanceMinor: 1_911_111_11, balanceOn: '2026-12-02', overdraft: { limitMinor: 2_534_567_89, limitOn: '2026-12-02', owedMinor: 1_911_111_11, availableMinor: 623_456_78, rateBp: 850, interestMinor: 13_273_97, interestSavedMinor: 2_873_42 } }
const gold = { ...base, id: 'a2', name: 'Made-up gold', kind: 'other_asset', balanceMinor: null, balanceOn: null, overdraft: null }

/** A made-up server; a value it is sent becomes the Account's balance, as the real one's newest snapshot does. */
function server(accounts: object[], refuse?: string) {
  const calls: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    const body = request.method === 'GET' ? '' : await request.text()
    calls.push(`${request.method} ${url.pathname}${url.search}${body && ' ' + body}`)
    if (request.method !== 'GET' && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
    if (url.pathname === '/api/people') return Response.json({ people: [{ id: 'p1', name: 'Asha Example' }] })
    if (url.pathname === '/api/finance/accounts') return Response.json({ accounts, asVisibleToYou: false })
    if (url.pathname === '/api/finance/transactions') return Response.json({ transactions: [] })
    if (url.pathname === '/api/finance/categories') return Response.json({ categories: [] })
    if (url.pathname.endsWith('/snapshots')) {
      if (refuse) return Response.json({ error: refuse }, { status: 400 })
      const sent: { onDate: string; amountMinor: number } = JSON.parse(body)
      accounts = accounts.map((account) => ({ ...account, balanceMinor: sent.amountMinor, balanceOn: sent.onDate }))
      return Response.json({ id: 's1' }, { status: 201 })
    }
    return Response.json({ error: 'made-up server: no such route' }, { status: 404 })
  })
  return calls
}
const show = (ui: React.ReactElement) => render(<SessionProvider value={{ me, refresh: () => {} }}>{ui}</SessionProvider>)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('an Overdraft loan says in words what is owed, its limit and when it was stated, what is available to withdraw and that it is not in net worth, its rate, and the interest its surplus saved (TXN-33, TXN-38, APP-23)', async () => {
  server([loan])
  show(<Account id="a1" />)
  await settled()
  for (const words of [
    'Owed INR 19,11,111.11',
    'Limit INR 25,34,567.89, as on 2026-12-02',
    'Available to withdraw INR 6,23,456.78. It already lowers what is owed, so it is not added to net worth.',
    'Interest rate 8.50% a year',
    'Interest for the month INR 13,273.97; interest saved by the surplus INR 2,873.42',
  ])
    expect(screen.getByText(words)).toBeTruthy()
})

test('a Member gives an other asset a value on a day, and the Account shows it (TXN-39)', async () => {
  const calls = server([gold])
  show(<Account id="a2" />)
  await settled()
  expect(screen.getByText('No value yet')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Value of Made-up gold'), { target: { value: '10,23,456.78' } })
  fireEvent.change(screen.getByLabelText('On the day, as YYYY-MM-DD'), { target: { value: '2026-09-06' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save the value' }))
  await settled()
  expect(calls).toContain(`POST /api/finance/accounts/a2/snapshots ${JSON.stringify({ onDate: '2026-09-06', amountMinor: 10_23_456_78 })}`)
  expect(screen.getByText('Value INR 10,23,456.78, as on 2026-09-06')).toBeTruthy()
})

test('a Member sets an Overdraft loan\'s limit beside what is owed; a value the server refuses is said in its words, and one that is no amount is never sent (TXN-36)', async () => {
  const calls = server([loan], 'The day cannot be after today.')
  show(<Account id="a1" />)
  await settled()
  fireEvent.change(screen.getByLabelText('What is owed on Made-up home loan'), { target: { value: 'lots' } })
  fireEvent.change(screen.getByLabelText('On the day, as YYYY-MM-DD'), { target: { value: '2026-12-01' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save the value' }))
  await settled()
  expect(screen.getByText('Not done: Type an amount, such as 1,25,000.50.')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('What is owed on Made-up home loan'), { target: { value: '18,12,345.67' } })
  fireEvent.change(screen.getByLabelText('Limit of Made-up home loan, if it changed'), { target: { value: '24,23,456.78' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save the value' }))
  await settled()
  expect(calls.filter((call) => call.startsWith('POST'))).toEqual([`POST /api/finance/accounts/a1/snapshots ${JSON.stringify({ onDate: '2026-12-01', amountMinor: 18_12_345_67, limitMinor: 24_23_456_78 })}`])
  expect(screen.getByText('Not done: The day cannot be after today.')).toBeTruthy()
})
