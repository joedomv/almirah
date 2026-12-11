// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { SessionProvider } from '../../core/shell/session'
import { Account } from './Account'
import { ProposedAccounts } from './ProposedAccounts'

vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: any) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

const me = { member: { name: 'Asha Example', email: 'asha@example.test', role: 'full', personId: 'p1', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
const people = [
  { id: 'p1', name: 'Asha Example' },
  { id: 'p2', name: 'Ravi Example' },
]
const proposal = { id: 'a1', name: 'HDFC Bank ending 9914', institution: 'HDFC Bank', kind: 'savings', currency: 'INR', identifiers: [{ type: 'account', value: '9914', holderId: null }], transactions: 2, emails: 3 }
const joint = { id: 'a2', name: 'Made-up joint savings', kind: 'savings', institution: 'HDFC Bank', currency: 'INR', ownerId: null, private: false, inTotals: true, balanceMinor: null, balanceOn: null, identifiers: [] }
const paid = { id: 't1', accountId: 'a2', date: '2026-12-05', time: null, amountMinor: 20_000, currency: 'INR', direction: 'debit', description: 'RAVI KUMAR', spenderId: 'p1', notes: null, status: 'provisional', originalAmountMinor: null, originalCurrency: null, captures: ['c1'] }

/** A made-up server. It refuses a body that does not say it is JSON, as the real one does. */
function server({ proposed = [proposal] as object[], accounts = [joint] as object[], transactions = [paid] as object[] } = {}) {
  const calls: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    const body = request.method === 'GET' ? '' : await request.text()
    calls.push(`${request.method} ${url.pathname}${url.search}${body && ' ' + body}`)
    // A DELETE carries no body.
    if (request.method === 'DELETE' && url.pathname.includes('/always/')) {
      accounts = accounts.map((account) => ({ ...account, statementsAlways: [] }))
      return new Response(null, { status: 204 })
    }
    if (request.method !== 'GET' && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
    if (url.pathname === '/api/people') return Response.json({ people })
    if (url.pathname === '/api/finance/accounts/proposed') return Response.json({ proposed })
    if (url.pathname === '/api/finance/accounts') return Response.json({ accounts, asVisibleToYou: false })
    if (url.pathname === '/api/finance/transactions') return Response.json({ transactions })
    if (url.pathname.endsWith('/confirm')) {
      proposed = []
      return Response.json({ id: 'a1' })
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

test('a proposed Account says where it came from and how many emails and Transactions wait in it (TXN-6, TXN-7, APP-29)', async () => {
  server()
  show(<ProposedAccounts />)
  await settled()
  expect(screen.getByText('HDFC Bank account ending 9914, found in 3 emails in your Gmail, with 2 Transactions. Only you can see it until you confirm it.')).toBeTruthy()
})

test('one proposed from a statement alone says so, not that it came from no email (TXN-25, APP-29)', async () => {
  server({ proposed: [{ ...proposal, transactions: 4, emails: 0 }] })
  show(<ProposedAccounts />)
  await settled()
  expect(screen.getByText('HDFC Bank account ending 9914, found in a statement, with 4 Transactions. Only you can see it until you confirm it.')).toBeTruthy()
})

test('the Member confirms it with a name, an Owner and a Private setting, Private and their own unless they choose otherwise (TXN-8)', async () => {
  const calls = server()
  show(<ProposedAccounts />)
  await settled()
  const name = screen.getByLabelText('Name for HDFC Bank ending 9914')
  fireEvent.change(name, { target: { value: 'Made-up family savings' } })
  // Private is a switch that says what it means (APP-17); the Owner choice is a labelled radio group, and only the Owner keeps an Account Private.
  expect(screen.getByRole('switch', { name: 'Keep HDFC Bank ending 9914 Private' }).getAttribute('aria-checked')).toBe('true')
  expect(screen.getByText("Private hides this from other Members in Almirah. It doesn't hide it from whoever runs the server.")).toBeTruthy()
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Owner of HDFC Bank ending 9914' })).getByRole('radio', { name: 'The Example Family' }))
  expect(screen.getByText('Only an Account you own can be Private.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm HDFC Bank ending 9914' }))
  await settled()
  expect(screen.getByText('Nothing is waiting for you.')).toBeTruthy()
  expect(calls).toContain('POST /api/finance/accounts/a1/confirm {"name":"Made-up family savings","ownerId":null,"private":false}')
})

test('Private stays on for an Account the Member keeps as their own', async () => {
  const calls = server()
  show(<ProposedAccounts />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm HDFC Bank ending 9914' }))
  await settled()
  screen.getByText('Nothing is waiting for you.')
  expect(calls).toContain('POST /api/finance/accounts/a1/confirm {"name":"HDFC Bank ending 9914","ownerId":"p1","private":true}')
})

test('or the Member adds its identifier to an Account they have (TXN-8)', async () => {
  const calls = server()
  show(<ProposedAccounts />)
  await settled()
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Which Account is HDFC Bank ending 9914?' })).getByRole('radio', { name: 'Made-up joint savings' }))
  expect(screen.queryByLabelText('Name for HDFC Bank ending 9914')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm HDFC Bank ending 9914' }))
  await settled()
  screen.getByText('Nothing is waiting for you.')
  expect(calls).toContain('POST /api/finance/accounts/a1/confirm {"accountId":"a2"}')
})

test('the Account screen shows its identifiers and its Transactions, each state in words (TXN-3, TXN-16, APP-23)', async () => {
  const calls = server({ accounts: [{ ...joint, identifiers: [{ type: 'account', value: '9914', holderId: null }] }] })
  show(<Account id="a2" />)
  await settled()
  expect(screen.getByRole('heading', { name: 'Made-up joint savings' })).toBeTruthy()
  expect(screen.getByText('Account ending 9914')).toBeTruthy()
  const rows = within(screen.getByRole('list', { name: 'Transactions' })).getAllByRole('listitem')
  expect(rows.map((row) => row.textContent)).toEqual(['2026-12-05. RAVI KUMAR. Paid INR 200.00. Spender: Asha Example. Provisional, from an alert. No Category.Ask about this'])
  // ASK-2: "Ask about this" on the Account and on each Transaction.
  expect(screen.getByRole('link', { name: 'Ask about Made-up joint savings' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Ask about 2026-12-05, INR 200.00' })).toBeTruthy()
  expect(calls).toContain('GET /api/finance/transactions?accountId=a2')
})

test('the Account screen says which of the Member’s statements go on it by themselves, and turns that off (TXN-25)', async () => {
  const says = 'Your Private HDFC Bank savings statements for this Account go on it by themselves, and everyone who sees it sees their rows.'
  const calls = server({ accounts: [{ ...joint, statementsAlways: [{ id: 'w1', says }] }] })
  show(<Account id="a2" />)
  await settled()
  expect(screen.getByText(says)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Turn this off' }))
  await settled()
  expect(calls).toContain('DELETE /api/finance/accounts/a2/always/w1')
  expect(screen.queryByText(says)).toBeNull()
})

test('opened from an answer\'s link, the Account screen marks the Transaction it cited (review finding 14)', async () => {
  server({ accounts: [joint] })
  show(<Account id="a2" transaction="t1" />)
  await settled()
  const rows = within(screen.getByRole('list', { name: 'Transactions' })).getAllByRole('listitem')
  expect(rows[0]!.getAttribute('aria-current')).toBe('true')
  expect(within(rows[0]!).getByText('The Transaction Ask linked to.')).toBeTruthy()
})

test('an Account with no Transactions yet says so', async () => {
  server({ transactions: [] })
  show(<Account id="a2" />)
  await settled()
  expect(screen.getByText('No Transactions yet.')).toBeTruthy()
})

test("when the Account changes, the previous one's late answer never replaces it, and its details go at once", async () => {
  const accounts = [
    { ...joint, id: 'a2', name: 'Made-up first', identifiers: [{ type: 'account', value: '1111', holderId: null }] },
    { ...joint, id: 'a3', name: 'Made-up second', identifiers: [{ type: 'account', value: '2222', holderId: null }] },
  ]
  const urlOf = (input: RequestInfo | URL, init?: RequestInit) => new URL(new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init).url)
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input, init)
    if (url.pathname === '/api/people') return Response.json({ people })
    if (url.pathname === '/api/finance/accounts') return Response.json({ accounts, asVisibleToYou: false })
    return Response.json({ transactions: [{ ...paid, accountId: url.searchParams.get('accountId'), description: `FOR ${url.searchParams.get('accountId')}` }] })
  })
  // The first Account's Transactions reach the server only when released, so settled() waits for the rest alone.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let gated = 0
  let late: Promise<Response> | undefined
  const answer = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (urlOf(input, init).searchParams.get('accountId') !== 'a2') return answer(input, init)
    gated++
    await held
    late = answer(input, init)
    return late
  })
  const { rerender } = show(<Account id="a2" />)
  await settled()
  expect(gated).toBe(1)
  rerender(
    <SessionProvider value={{ me, refresh: () => {} }}>
      <Account id="a3" />
    </SessionProvider>,
  )
  await settled()
  expect(screen.getByText('Account ending 2222')).toBeTruthy()
  // The first Account's answer comes now, last.
  await act(async () => {
    release()
    await held
    expect((await late!).ok).toBe(true)
  })
  await settled()
  expect(screen.getByRole('heading', { name: 'Made-up second' })).toBeTruthy()
  expect(screen.queryByText('Account ending 1111')).toBeNull()
  expect(screen.queryByText(/FOR a2/)).toBeNull()
})
