// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled, unknownRequest } from '../../test-support'
import { SessionProvider } from '../../core/shell/session'
import { Accounts } from './Accounts'
import { FinanceCard } from './FinanceCard'

vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: any) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

const asha = { id: 'p1', name: 'Asha Example', email: 'asha@example.test', role: 'full' }
const ravi = { id: 'p2', name: 'Ravi Example', email: 'ravi@example.test', role: 'full' }
const me = { member: { name: 'Asha Example', email: 'asha@example.test', role: 'full', personId: 'p1', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
const account = { id: 'a1', name: 'Made-up savings', kind: 'savings', institution: 'Example Bank', currency: 'INR', ownerId: null, private: false, inTotals: true, balanceMinor: 1_250_000, balanceOn: '2026-03-04' }

/** A made-up server holding Accounts. It refuses a body that does not say it is JSON, as the real one does. */
/** Net worth as the server answers it: today's total in the Home currency, and the trend of stored days ending today. */
const worthOf = (totalMinor: number, more: object = {}) => ({ onDate: '2026-12-10', currency: 'INR', totalMinor, stale: 0, fromStatement: 0, unvalued: 0, trend: [{ day: '2026-12-10', valueMinor: totalMinor }], ...more })

function server({ accounts = [] as (typeof account | object)[], asVisibleToYou = false, worth = worthOf(0), refuse = '' } = {}) {
  const calls: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const path = new URL(request.url).pathname
    const body = request.method === 'GET' ? '' : await request.text()
    calls.push(`${request.method} ${path}${body && ' ' + body}`)
    if (request.method !== 'GET' && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
    if (request.method !== 'GET' && refuse) return Response.json({ error: refuse }, { status: 403 })
    const route = `${request.method} ${path}`
    // What the screen sends is checked before it is used, as the server checks it (health 9).
    const sent: unknown = body ? JSON.parse(body) : undefined
    const fields: Record<string, unknown> = typeof sent === 'object' && sent !== null ? { ...sent } : {}
    if (route === 'GET /api/people') return Response.json({ people: [asha, ravi] })
    if (route === 'GET /api/finance/net-worth') return Response.json({ ...worth, asVisibleToYou, hasAccounts: accounts.length > 0 })
    if (route === 'GET /api/finance/spending') return Response.json({ currency: 'INR', totalMinor: 65_000, groups: [], unconverted: [], asVisibleToYou })
    if (route === 'GET /api/finance/accounts') return Response.json({ accounts, asVisibleToYou })
    if (route === 'GET /api/finance/bills') return Response.json({ bills: [], today: '2026-12-10', asVisibleToYou })
    if (route === 'POST /api/finance/accounts' && typeof fields.name === 'string' && typeof fields.kind === 'string') {
      accounts = [...accounts, { ...account, ...fields, id: 'a9', balanceMinor: typeof fields.balanceMinor === 'number' ? fields.balanceMinor : null }]
      return Response.json({ id: 'a9' }, { status: 201 })
    }
    const patched = /^PATCH \/api\/finance\/accounts\/([^/]+)$/.exec(route)?.[1]
    if (patched && accounts.some((a) => 'id' in a && a.id === patched)) {
      accounts = accounts.map((a) => ('id' in a && a.id === patched ? { ...a, ...fields } : a))
      return Response.json({ ok: true })
    }
    return unknownRequest(request)
  })
  return calls
}
const show = (ui: React.ReactElement) => render(<SessionProvider value={{ me, refresh: () => {} }}>{ui}</SessionProvider>)
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const rows = async () => {
  await settled()
  return within(screen.getByRole('list', { name: 'Accounts' })).getAllByRole('listitem')
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('Accounts lists each Account with its kind, Owner and balance, and a lock on a Private one (APP-16)', async () => {
  server({ accounts: [account, { ...account, id: 'a2', name: 'Made-up card', kind: 'credit_card', ownerId: 'p1', private: true, balanceMinor: null }] })
  show(<Accounts />)
  const [shared, mine] = await rows()
  expect(shared!.textContent).toBe('Made-up savings. Savings or current, Example Bank. Owner: The Example Family. Balance INR 12,500.00')
  expect(within(shared!).queryByRole('img', { name: 'Private' })).toBeNull()
  expect(mine!.textContent).toContain('Made-up card. Credit card, Example Bank. Owner: Asha Example. No balance yet')
  expect(within(mine!).getByRole('img', { name: 'Private' })).toBeTruthy()
})

test('a list that leaves out a hidden Account says "As visible to you", and one that does not stays quiet (APP-10)', async () => {
  server({ accounts: [account], asVisibleToYou: true })
  show(<Accounts />)
  await rows()
  expect(screen.getByText('As visible to you')).toBeTruthy()
  cleanup()

  server({ accounts: [account] })
  show(<Accounts />)
  await rows()
  expect(screen.queryByText('As visible to you')).toBeNull()
})

test('a Member adds a Private Account of their own, with a kind and a balance (TXN-5)', async () => {
  const calls = server()
  show(<Accounts />)
  await settled()
  expect(screen.getByText('No Accounts yet.')).toBeTruthy()
  type('Name', 'Made-up deposit')
  fireEvent.click(screen.getByRole('radio', { name: 'Deposit (FD, RD)' }))
  type('Institution', 'Example Bank')
  await settled()
  fireEvent.click(screen.getByRole('radio', { name: 'Asha Example' }))
  type('Balance', '5,000.50')
  fireEvent.click(screen.getByRole('switch', { name: 'Private' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add the Account' }))

  const [added] = await rows()
  expect(added!.textContent).toContain('Made-up deposit')
  expect(calls).toContain(
    `POST /api/finance/accounts ${JSON.stringify({ name: 'Made-up deposit', kind: 'deposit', institution: 'Example Bank', currency: 'INR', ownerId: 'p1', private: true, inTotals: true, balanceMinor: 500_050 })}`,
  )
  // The form is ready for the next one.
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('')
})

test('all ten kinds of Account are offered (TXN-2)', async () => {
  server()
  show(<Accounts />)
  await settled()
  const kinds = within(screen.getByRole('radiogroup', { name: 'Kind' })).getAllByRole('radio')
  expect(kinds.map((kind) => kind.getAttribute('aria-label'))).toEqual([
    'Savings or current', 'Credit card', 'Deposit (FD, RD)', 'Loan', 'Overdraft loan', 'Wallet', 'Investment', 'Retirement (EPF, PPF, NPS)', 'Cash', 'Other asset',
  ])
  expect(kinds.filter((kind) => kind.getAttribute('aria-checked') === 'true')).toHaveLength(1)
})

test('the Private control says what Private means, and is offered only for the Member\'s own Account (APP-17, HH-22, HH-26)', async () => {
  server()
  show(<Accounts />)
  // Owned by the Almirah to begin with: no Private control.
  await settled()
  screen.getByRole('radio', { name: 'Ravi Example' })
  expect(screen.queryByRole('switch', { name: 'Private' })).toBeNull()
  expect(screen.getByText('Only an Account you own can be Private.')).toBeTruthy()

  fireEvent.click(screen.getByRole('radio', { name: 'Asha Example' }))
  expect(screen.getByRole('switch', { name: 'Private' }).getAttribute('aria-checked')).toBe('false')
  expect(screen.getByText("Private hides this from other Members in Almirah. It doesn't hide it from whoever runs the server.")).toBeTruthy()

  // Chosen, then handed to someone else: the choice does not travel with it.
  fireEvent.click(screen.getByRole('switch', { name: 'Private' }))
  fireEvent.click(screen.getByRole('radio', { name: 'Ravi Example' }))
  fireEvent.click(screen.getByRole('radio', { name: 'Asha Example' }))
  expect(screen.getByRole('switch', { name: 'Private' }).getAttribute('aria-checked')).toBe('false')
})

test('a Member makes their own Account Private, or stops, from the list', async () => {
  const calls = server({ accounts: [{ ...account, ownerId: 'p1' }, { ...account, id: 'a2', name: 'Made-up joint' }] })
  show(<Accounts />)
  await rows()
  // Not theirs to make Private.
  expect(screen.queryByRole('button', { name: 'Make Made-up joint Private' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Make Made-up savings Private' }))
  await settled()
  expect(screen.getByRole('button', { name: 'Stop keeping Made-up savings Private' })).toBeTruthy()
  expect(calls).toContain(`PATCH /api/finance/accounts/a1 ${JSON.stringify({ private: true })}`)
  expect(within((await rows())[0]!).getByRole('img', { name: 'Private' })).toBeTruthy()
})

test('the button that makes an existing Account Private says what Private means, right beside it (APP-17, HH-26)', async () => {
  server({ accounts: [{ ...account, ownerId: 'p1' }, { ...account, id: 'a2', name: 'Made-up hidden', ownerId: 'p1', private: true }] })
  show(<Accounts />)
  await rows()
  // The add form is set to the Almirah as Owner, so the sentence on the screen is the button's own, and there is one.
  expect(screen.queryByRole('switch', { name: 'Private' })).toBeNull()
  const said = screen.getAllByText("Private hides this from other Members in Almirah. It doesn't hide it from whoever runs the server.")
  expect(said).toHaveLength(1)
  const button = screen.getByRole('button', { name: 'Make Made-up savings Private' })
  expect(button.parentElement!.contains(said[0]!)).toBe(true)
})

test('a Member can leave an Account out of household totals, and the list says so in words (TXN-1, APP-23)', async () => {
  const calls = server({ accounts: [{ ...account, inTotals: false }] })
  show(<Accounts />)
  expect((await rows())[0]!.textContent).toContain('Balance INR 12,500.00. Not in household totals')
  const include = screen.getByRole('switch', { name: 'Include in household totals' })
  expect(include.getAttribute('aria-checked')).toBe('true')
  type('Name', 'Made-up coin jar')
  fireEvent.click(include)
  fireEvent.click(screen.getByRole('button', { name: 'Add the Account' }))
  await settled()
  screen.getByText(/Made-up coin jar/)
  expect(calls.find((call) => call.startsWith('POST'))).toContain('"inTotals":false')
})

test('a name or a balance that will not do is said in words before anything is sent (APP-23)', async () => {
  const calls = server()
  show(<Accounts />)
  await settled()
  screen.getByText('No Accounts yet.')
  fireEvent.click(screen.getByRole('button', { name: 'Add the Account' }))
  expect(screen.getByRole('alert').textContent).toBe('Not done: Give the Account a name.')
  type('Name', 'Made-up')
  type('Balance', 'lots')
  fireEvent.click(screen.getByRole('button', { name: 'Add the Account' }))
  expect(screen.getByRole('alert').textContent).toBe('Not done: Write the balance as a number, such as 1250.50.')
  expect(calls.filter((call) => call.startsWith('POST'))).toEqual([])
})

test('when the server refuses, the Member is told why in its words', async () => {
  server({ refuse: 'A record owned by the Almirah cannot be Private.' })
  show(<Accounts />)
  await settled()
  screen.getByText('No Accounts yet.')
  type('Name', 'Made-up')
  fireEvent.click(screen.getByRole('button', { name: 'Add the Account' }))
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('Not done: A record owned by the Almirah cannot be Private.')
})

test('every control on the Accounts screen has a screen-reader label (APP-23)', async () => {
  server({ accounts: [{ ...account, ownerId: 'p1', private: true }] })
  const { container } = show(<Accounts />)
  await rows()
  fireEvent.click(screen.getByRole('radio', { name: 'Asha Example' }))
  const controls = [...container.querySelectorAll('input, button, [role=button], [role=radio], [role=switch], [role=img]')]
  expect(controls.length).toBeGreaterThan(15)
  for (const control of controls) expect(control.getAttribute('aria-label'), control.outerHTML).toBeTruthy()
  // Text follows the reader's text size: nothing is sized in pixels.
  expect(container.innerHTML).not.toMatch(/font-size:\s*\d+px/)
})

test('the Finance card on Home shows net worth in the Home currency, and its trend in words and as a picture a screen reader names (APP-9, HLD-19, HLD-34)', async () => {
  const trend = [{ day: '2026-09-11', valueMinor: 6_200_000 }, { day: '2026-11-01', valueMinor: 6_250_000 }, { day: '2026-12-10', valueMinor: 6_300_000 }]
  server({ accounts: [account], worth: worthOf(6_300_000, { trend }) })
  show(<FinanceCard />)
  await settled()
  expect(screen.getByText('Net worth: INR 63,000.00')).toBeTruthy()
  const words = 'Up INR 1,000.00 since 2026-09-11, from INR 62,000.00.'
  expect(screen.getByText(words)).toBeTruthy()
  expect(screen.getByRole('img', { name: `Net worth since 2026-09-11. ${words}` })).toBeTruthy()
  expect(screen.queryByText(/without a current price|not valued/)).toBeNull()
  expect(screen.queryByText('As visible to you')).toBeNull()
  expect(screen.getByRole('link', { name: 'Accounts' }).getAttribute('href')).toBe('/manage/accounts')
})

test('a total that includes Holdings without a current price, or leaves some out, says so in words (HLD-29, HLD-30)', async () => {
  server({ accounts: [account], worth: worthOf(6_300_000, { stale: 3, unvalued: 1 }) })
  show(<FinanceCard />)
  await settled()
  expect(screen.getByText('Includes 3 holdings without a current price.')).toBeTruthy()
  expect(screen.getByText('1 holding or Account could not be valued and is left out.')).toBeTruthy()
})

test('a total that includes Holdings worked out from emails no one has checked says so in words (review finding 3)', async () => {
  server({ accounts: [account], worth: worthOf(6_300_000, { unchecked: 2 }) })
  show(<FinanceCard />)
  await settled()
  expect(screen.getByText('Includes 2 holdings worked out from emails; not checked.')).toBeTruthy()
})

test('a net worth that leaves out a hidden Account is labelled "As visible to you" (APP-10)', async () => {
  server({ accounts: [account], worth: worthOf(100), asVisibleToYou: true })
  show(<FinanceCard />)
  // Net worth, this month's spending and the Bills-due count each leave out the hidden Account.
  await settled()
  expect(screen.getAllByText('As visible to you')).toHaveLength(3)
})

test("the card shows this month's spending, as visible to the Viewer, and opens Spending (APP-9, TXN-31)", async () => {
  server({ accounts: [account], asVisibleToYou: true })
  show(<FinanceCard />)
  await settled()
  expect(screen.getByText('Spent this month: INR 650.00')).toBeTruthy()
  expect(screen.getAllByText('As visible to you')).toHaveLength(3)
  expect(screen.getByRole('link', { name: 'Spending' }).getAttribute('href')).toBe('/spending')
})

test('with Accounts but nothing yet to value them by, the card says so, with no figure', async () => {
  server({ accounts: [{ ...account, balanceMinor: null }] })
  show(<FinanceCard />)
  await settled()
  expect(screen.getByText('No Accounts with a value yet.')).toBeTruthy()
  expect(screen.queryByText(/Net worth:/)).toBeNull()
})

test("the card's figures follow Home's scope: for a Person, their Accounts, what they spent and their Bills due; this month is the server's (APP-8, APP-9, findings 11, 13)", async () => {
  const asked: string[] = []
  fakeFetch(async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test')
    asked.push(`${url.pathname}${url.search}`)
    if (url.pathname === '/api/finance/net-worth') return Response.json({ ...worthOf(2_000), asVisibleToYou: false, hasAccounts: true })
    // A Bill with one Cycle overdue and the next due, and one paid; a suggestion with one due, which is no Bill yet: one Bill due (review finding 15).
    const cycles = [{ status: 'paid' }, { status: 'overdue' }, { status: 'due' }]
    if (url.pathname === '/api/finance/bills') return Response.json({ today: '2026-12-10', bills: [{ status: 'confirmed', cycles }, { status: 'suggested', cycles: [{ status: 'due' }] }] })
    return Response.json({ month: '2026-12', from: '2026-12-01', to: '2026-12-31', currency: 'INR', totalMinor: 45_000, groups: [], unconverted: [], asVisibleToYou: false })
  })
  show(<FinanceCard personId="p2" />)
  await settled()
  expect(screen.getByText('Spent this month: INR 450.00')).toBeTruthy()
  expect(screen.getByText('1 Bill due')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Bills' }).getAttribute('href')).toBe('/bills')
  // One request for each figure; no Accounts list just to know whether there are any (#55 review finding 12).
  expect(asked.sort()).toEqual(['/api/finance/bills?persons=p2', '/api/finance/net-worth?persons=p2', '/api/finance/spending?by=account&persons=p2'])
})

test('before any data exists, the card says "Connect Gmail to begin" and shows no figures (APP-31, acceptance 8)', async () => {
  server()
  show(<FinanceCard />)
  await settled()
  expect(screen.getByText('Connect Gmail to begin.')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Connect Gmail' }).getAttribute('href')).toBe('/manage/sources')
  // Its figures come once there are Accounts: no zero, no made-up total, no empty list.
  expect(screen.queryByText(/Net worth:/)).toBeNull()
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByText(/INR|Spent this month|Bills? due/)).toBeNull()
})

test('each Account shows the date of its last alert email, and a warning in words when alerts may not be reaching the inbox (APP-32, APP-23)', async () => {
  server({ accounts: [{ ...account, lastAlertOn: '2026-11-02', alertsMissing: true }, { ...account, id: 'a2', name: 'Made-up wallet', lastAlertOn: null, alertsMissing: false }] })
  show(<Accounts />)
  await settled()
  expect(screen.getByText('Last alert email: 2026-11-02.')).toBeTruthy()
  expect(screen.getByText('Warning: Made-up savings has statement rows but no alert email for 30 days. Its alerts may not be reaching this inbox.')).toBeTruthy()
  expect(screen.getByText('No alert email yet.')).toBeTruthy()
})

test('an Account INDmoney gave a value for says so, beside its balance (HLD-26, #59 review finding 8)', async () => {
  server({ accounts: [{ ...account, id: 'a3', name: 'Made-up EPF', kind: 'retirement', balanceMinor: 222_222, fromIndmoney: { amountMinor: 333_333, onDate: '2026-03-04' } }] })
  show(<Accounts />)
  await settled()
  expect(screen.getByText(/From INDmoney on 2026-03-04: INR 3,333\.33\./)).toBeTruthy()
})

test('a Bills-due count that leaves out a hidden Bill says "As visible to you", like every other total (APP-10, final review finding 10)', async () => {
  fakeFetch(async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test')
    if (url.pathname === '/api/finance/net-worth') return Response.json({ ...worthOf(2_000), asVisibleToYou: false, hasAccounts: true })
    if (url.pathname === '/api/finance/bills') return Response.json({ today: '2026-12-10', bills: [], asVisibleToYou: true })
    return Response.json({ month: '2026-12', from: '2026-12-01', to: '2026-12-31', currency: 'INR', totalMinor: 45_000, groups: [], unconverted: [], asVisibleToYou: false })
  })
  show(<FinanceCard />)
  await settled()
  expect(screen.getByText('0 Bills due')).toBeTruthy()
  expect(screen.getAllByText('As visible to you')).toHaveLength(1)
})
