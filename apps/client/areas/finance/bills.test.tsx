// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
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

/** A made-up server with these Bills; records each change sent, refusing one that is not JSON. */
function server(bills: object[]) {
  const sent: { method: string; path: string; body: unknown }[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/api/finance/bills') return Response.json({ today: '2026-12-18', bills })
    if (request.method === 'GET' && url.pathname === '/api/finance/accounts') return Response.json({ accounts: [{ id: 'a1', name: 'Made-up savings' }], asVisibleToYou: false })
    const text = await request.text()
    const body: unknown = text ? JSON.parse(text) : null
    sent.push({ method: request.method, path: url.pathname, body })
    return request.method === 'DELETE' || url.pathname.endsWith('/dismiss') ? new Response(null, { status: 204 }) : Response.json({ ok: true })
  })
  return sent
}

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
  const list = await screen.findByRole('list', { name: 'Bills' })
  const headers = within(list).getAllByRole('heading').map((h) => h.textContent)
  expect(headers).toEqual(['Made-up broadband', 'Made-up rent'])
  expect(screen.getByText('Made-up broadband: Overdue. INR 999.00, due 2026-12-17.')).toBeTruthy()
  expect(screen.getByText('Made-up broadband: Paid. INR 999.00, due 2026-11-17.')).toBeTruthy()
  // A paid Cycle offers nothing more to do.
  expect(screen.queryByRole('button', { name: 'Mark Made-up broadband due 2026-11-17 paid' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Mark Made-up broadband due 2026-12-17 paid' }))
  await vi.waitFor(() => expect(sent).toEqual([{ method: 'PATCH', path: '/api/finance/cycles/c3', body: { status: 'paid', transactionId: null } }]))
})

test('a Bill added by hand is sent with its Account, amount in paise, first due date and schedule (CAT-21)', async () => {
  const sent = server([])
  render(<Bills />)
  fireEvent.change(await screen.findByLabelText('Bill name'), { target: { value: 'Made-up water' } })
  fireEvent.change(screen.getByLabelText('Expected amount'), { target: { value: '1,250.50' } })
  fireEvent.change(screen.getByLabelText('First due date, such as 2026-12-20'), { target: { value: '2026-12-28' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Quarterly' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add the Bill' }))
  await vi.waitFor(() =>
    expect(sent).toEqual([{ method: 'POST', path: '/api/finance/bills', body: { accountId: 'a1', name: 'Made-up water', expectedMinor: 125_050, dueOn: '2026-12-28', every: 'quarter', fixed: false } }]),
  )
})

test('Notifications shows a suggestion to confirm or dismiss, and a Cycle that is due; nothing upcoming (CAT-19, CAT-28)', async () => {
  const sent = server([
    bill('b1', 'Made-up rent', 'confirmed', [cycle('c1', '2027-01-05', 'upcoming')]),
    bill('b2', 'Made-up broadband', 'confirmed', [cycle('c3', '2026-12-20', 'due')]),
    bill('b3', 'Shopmart', 'suggested', [], '2026-12-29'),
  ])
  render(<BillNotices />)
  expect(await screen.findByText('Suggested Bill: Shopmart, INR 999.00, monthly, next due 2026-12-29.')).toBeTruthy()
  expect(screen.getByText('Made-up broadband: Due. INR 999.00, due 2026-12-20.')).toBeTruthy()
  expect(screen.queryByText(/Made-up rent/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Shopmart' }))
  await vi.waitFor(() => expect(sent).toEqual([{ method: 'POST', path: '/api/finance/bills/suggestions/b3/confirm', body: { dueOn: '2026-12-29' } }]))
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss Shopmart' }))
  await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ method: 'POST', path: '/api/finance/bills/suggestions/b3/dismiss' }))
})
