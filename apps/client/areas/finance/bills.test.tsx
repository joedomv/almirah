// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { BillNotices, Bills } from './Bills'

// Finance → Bills and the Bills in Notifications (CAT-19, CAT-21, CAT-25, CAT-26, CAT-28, APP-23).

const cycle = (id: string, dueOn: string, status: string) => ({ id, dueOn, expectedMinor: 99_900, status, transactionId: null })
const bill = (id: string, name: string, status: string, cycles: object[], dueOn: string | null = null) => ({
  id,
  kind: 'payee',
  name,
  accountId: 'a1',
  currency: 'INR',
  payeeId: null,
  instruction: null,
  every: 'month',
  everyDays: null,
  expectedMinor: 99_900,
  fixed: false,
  status,
  dueOn,
  rateBp: null,
  cycles,
})

/** The made-up Account's Transactions, with their Payees. */
const transactions = [
  { id: 't1', date: '2026-12-16', amountMinor: 99_900, currency: 'INR', description: 'MADE-UP FIBRE CO', payee: { id: 'p1', name: 'Made-up Fibre Co', kind: 'business' } },
  { id: 't2', date: '2026-10-01', amountMinor: 5_000, currency: 'INR', description: 'MADE-UP SHOP', payee: { id: 'p2', name: 'Made-up Shop', kind: 'business' } },
]

/** A made-up server with these Bills; records each change sent, refusing one that is not JSON. */
function server(bills: object[]) {
  const sent: { method: string; path: string; body: unknown }[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/api/finance/bills') return Response.json({ today: '2026-12-18', bills })
    if (request.method === 'GET' && url.pathname === '/api/finance/transactions') return Response.json({ transactions })
    if (request.method === 'GET' && url.pathname === '/api/finance/accounts') return Response.json({ accounts: [{ id: 'a1', name: 'Made-up savings' }], asVisibleToYou: false })
    const text = await request.text()
    const body: unknown = text ? JSON.parse(text) : null
    sent.push({ method: request.method, path: url.pathname, body })
    return request.method === 'DELETE' || url.pathname.endsWith('/dismiss') ? new Response(null, { status: 204 }) : Response.json({ ok: true })
  })
  return sent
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

test('Bills lists those with a Cycle due or overdue first, each status in words, and marks one paid (CAT-25, CAT-26, APP-23)', async () => {
  const sent = server([
    bill('b1', 'Made-up rent', 'confirmed', [cycle('c1', '2027-01-05', 'upcoming')]),
    bill('b2', 'Made-up broadband', 'confirmed', [cycle('c2', '2026-11-17', 'paid'), cycle('c3', '2026-12-17', 'overdue')]),
  ])
  render(<Bills />)
  await settled()
  const list = screen.getByRole('list', { name: 'Bills' })
  const headers = within(list).getAllByRole('heading').map((h) => h.textContent)
  expect(headers).toEqual(['Made-up broadband', 'Made-up rent'])
  expect(screen.getByText('Made-up broadband: Overdue. INR 999.00, due 2026-12-17.')).toBeTruthy()
  expect(screen.getByText('Made-up broadband: Paid. INR 999.00, due 2026-11-17.')).toBeTruthy()
  // A paid Cycle offers nothing more to do.
  expect(screen.queryByRole('button', { name: 'Mark Made-up broadband due 2026-11-17 paid' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Mark Made-up broadband due 2026-12-17 paid' }))
  await settled()
  expect(sent).toEqual([{ method: 'PATCH', path: '/api/finance/cycles/c3', body: { status: 'paid', transactionId: null } }])
})

test('a Bill added by hand is sent with its Account, amount in paise, first due date and schedule (CAT-21)', async () => {
  const sent = server([])
  render(<Bills />)
  await settled()
  fireEvent.change(screen.getByLabelText('Bill name'), { target: { value: 'Made-up water' } })
  fireEvent.change(screen.getByLabelText('Expected amount'), { target: { value: '1,250.50' } })
  fireEvent.change(screen.getByLabelText('First due date, such as 2026-12-20'), { target: { value: '2026-12-28' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Quarterly' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add the Bill' }))
  await settled()
  expect(sent).toEqual([{ method: 'POST', path: '/api/finance/bills', body: { accountId: 'a1', name: 'Made-up water', expectedMinor: 125_050, dueOn: '2026-12-28', every: 'quarter', fixed: false } }])
})

test('Notifications shows a suggestion to confirm or dismiss, and a Cycle that is due; nothing upcoming (CAT-19, CAT-28)', async () => {
  const sent = server([
    bill('b1', 'Made-up rent', 'confirmed', [cycle('c1', '2027-01-05', 'upcoming')]),
    bill('b2', 'Made-up broadband', 'confirmed', [cycle('c3', '2026-12-20', 'due')]),
    bill('b3', 'Shopmart', 'suggested', [], '2026-12-29'),
  ])
  render(<BillNotices />)
  await settled()
  expect(screen.getByText('Suggested Bill: Shopmart, INR 999.00, monthly, next due 2026-12-29.')).toBeTruthy()
  expect(screen.getByText('Made-up broadband: Due. INR 999.00, due 2026-12-20.')).toBeTruthy()
  expect(screen.queryByText(/Made-up rent/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Shopmart' }))
  await settled()
  expect(sent).toEqual([{ method: 'POST', path: '/api/finance/bills/suggestions/b3/confirm', body: { dueOn: '2026-12-29' } }])
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss Shopmart' }))
  await settled()
  expect(sent.at(-1)).toMatchObject({ method: 'POST', path: '/api/finance/bills/suggestions/b3/dismiss' })
})

test('a Bill added by hand can name its Payee, from its Account\'s payments, and a custom interval (CAT-16, CAT-21, review finding 13)', async () => {
  const sent = server([])
  render(<Bills />)
  await settled()
  fireEvent.change(screen.getByLabelText('Bill name'), { target: { value: 'Made-up fibre' } })
  fireEvent.change(screen.getByLabelText('Expected amount'), { target: { value: '999' } })
  fireEvent.change(screen.getByLabelText('First due date, such as 2026-12-20'), { target: { value: '2026-12-28' } })
  await settled()
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Payee' })).getByRole('radio', { name: 'Made-up Fibre Co' }))
  fireEvent.click(screen.getByRole('radio', { name: 'Every so many days' }))
  fireEvent.change(screen.getByLabelText('Days between'), { target: { value: '14' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add the Bill' }))
  await settled()
  expect(sent).toEqual([{ method: 'POST', path: '/api/finance/bills', body: { accountId: 'a1', name: 'Made-up fibre', expectedMinor: 99_900, dueOn: '2026-12-28', every: 'days', everyDays: 14, fixed: false, payeeId: 'p1' } }])
})

test('a Bill is edited: its name, Payee, amount, whether it is fixed, its interval, and an Overdraft loan\'s interest rate (CAT-21, CAT-29, review finding 13)', async () => {
  const sent = server([bill('b1', 'Made-up rent', 'confirmed', [cycle('c1', '2027-01-05', 'upcoming')]), { ...bill('b2', 'Made-up overdraft interest', 'confirmed', []), kind: 'interest' }])
  render(<Bills />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Edit Made-up rent' }))
  fireEvent.change(screen.getByLabelText('Name of Made-up rent'), { target: { value: 'Made-up flat rent' } })
  fireEvent.change(screen.getByLabelText('Expected amount of Made-up rent'), { target: { value: '1,000' } })
  await settled()
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Payee of Made-up rent' })).getByRole('radio', { name: 'Made-up Fibre Co' }))
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'How often Made-up rent is due' })).getByRole('radio', { name: 'Quarterly' }))
  fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Is Made-up rent always the same amount?' })).getByRole('radio', { name: 'Always the same' }))
  expect(screen.queryByLabelText('Yearly interest rate of Made-up rent, in percent')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Save Made-up rent' }))
  await settled()
  expect(sent).toEqual([{ method: 'PATCH', path: '/api/finance/bills/b1', body: { name: 'Made-up flat rent', payeeId: 'p1', expectedMinor: 100_000, fixed: true, every: 'quarter', everyDays: null } }])
  fireEvent.click(screen.getByRole('button', { name: 'Edit Made-up overdraft interest' }))
  fireEvent.change(screen.getByLabelText('Yearly interest rate of Made-up overdraft interest, in percent'), { target: { value: '9.5' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save Made-up overdraft interest' }))
  await settled()
  expect(sent.at(-1)).toMatchObject({ path: '/api/finance/bills/b2', body: { rateBp: 950 } })
})

test('a Cycle is linked to a payment near its due date, and a paid one is opened again (CAT-26, review finding 13)', async () => {
  const sent = server([bill('b1', 'Made-up fibre', 'confirmed', [cycle('c0', '2026-11-17', 'paid'), cycle('c1', '2026-12-17', 'overdue')])])
  render(<Bills />)
  await settled()
  const choice = screen.getByRole('radiogroup', { name: 'Payment that paid Made-up fibre due 2026-12-17' })
  // Only payments near its due date are offered.
  expect(within(choice).getAllByRole('radio').map((r) => r.textContent)).toEqual(['○ 2026-12-16. MADE-UP FIBRE CO. INR 999.00'])
  fireEvent.click(within(choice).getByRole('radio'))
  fireEvent.click(screen.getByRole('button', { name: 'Link the payment to Made-up fibre due 2026-12-17' }))
  await settled()
  expect(sent).toEqual([{ method: 'PATCH', path: '/api/finance/cycles/c1', body: { status: 'paid', transactionId: 't1' } }])
  fireEvent.click(screen.getByRole('button', { name: 'Reopen Made-up fibre due 2026-11-17' }))
  await settled()
  expect(sent.at(-1)).toEqual({ method: 'PATCH', path: '/api/finance/cycles/c0', body: { status: 'open', transactionId: null } })
})

test('each Bill offers "Ask about this", opening Ask on that Bill (ASK-2)', async () => {
  server([bill('b1', 'Made-up rent', 'confirmed', [cycle('c1', '2027-01-05', 'upcoming')])])
  render(<Bills />)
  await settled()
  expect(screen.getByRole('link', { name: 'Ask about Made-up rent' }).getAttribute('href')).toBe('/ask?table=bill&id=b1')
})
