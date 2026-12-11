// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { Review } from '../../core/review/Review'
import { SessionProvider } from '../../core/shell/session'
import { FinanceReview } from './ReviewItem'

// Finance's Review view links to Documents for an unread statement (HLD-10).
vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: any) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

// "What was this for?" in Notifications (CAT-13 to CAT-15, APP-23). Every name and amount here is made up.

const me = { member: { name: 'Asha Example', email: 'asha@example.test', role: 'full', personId: 'p1', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
const fields = { institution: 'HDFC Bank', identifier: { type: 'account', value: '9914' }, accountKind: 'savings', direction: 'debit', amountMinor: 50_000, currency: 'INR', date: '2026-12-05', description: 'AARAV MEHTA', reference: null }
const help = { id: 'c1', name: 'Home & Family › Household help' }
const gifts = { id: 'c2', name: 'Home & Family › Gifts & occasions' }
const view = {
  id: 'q1',
  kind: 'finance.payee-question',
  fields,
  accounts: [],
  candidates: [],
  cycles: [],
  questions: [
    { payee: { id: 'pa', name: 'Aarav Mehta' }, payments: [{ id: 't1', date: '2026-12-05', amountMinor: 50_000, currency: 'INR' }, { id: 't2', date: '2026-12-05', amountMinor: 70_000, currency: 'INR' }], likeliest: [help, gifts] },
    { payee: { id: 'pd', name: 'Diya Sharma' }, payments: [{ id: 't3', date: '2026-12-05', amountMinor: 30_000, currency: 'INR' }], likeliest: [gifts] },
  ],
  categories: [{ id: 'g1', name: 'Home & Family', parentId: null }, { ...help, parentId: 'g1' }, { ...gifts, parentId: 'g1' }, { id: 'c3', name: 'Education › Tuition & coaching', parentId: 'g9' }],
}

/** A made-up server holding one question item. It refuses a body that does not say it is JSON, as the real one does. `refuse` answers every answer with 409, as when the payments were answered meanwhile. */
function server({ refuse = false } = {}) {
  const calls: string[] = []
  const gets: string[] = []
  let answered: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    if (request.method === 'POST' && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
    const open = view.questions.filter((q) => !answered.includes(q.payee.id))
    if (request.method === 'GET') gets.push(url.pathname)
    if (url.pathname === '/api/review') return Response.json({ items: [{ id: 'q1', kind: 'finance.payee-question' }] })
    if (request.method === 'GET' && url.pathname === '/api/finance/review/q1') return Response.json({ id: 'q1', kind: view.kind, fields, accounts: [], candidates: [], cycles: [], date: '2026-12-05', count: open.reduce((n, q) => n + q.payments.length, 0) })
    if (url.pathname === '/api/finance/review/q1/questions') return Response.json({ questions: open, categories: view.categories })
    const body = await request.text()
    calls.push(`${request.method} ${url.pathname} ${body}`)
    answered = [...answered, JSON.parse(body).payeeId]
    return refuse ? Response.json({ error: 'Those payments are no longer all asked about. Look at them again.' }, { status: 409 }) : Response.json({ status: 'merged' })
  })
  return { calls, gets }
}
/** Notifications, and the question item opened. */
async function opened() {
  render(<SessionProvider value={{ me, refresh: () => {} }}>{<Review views={{ finance: FinanceReview }} />}</SessionProvider>)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Answer what the payments of 2026-12-05 were for' }))
  await settled()
  screen.getByText('What were these payments to people for?')
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('Notifications lists the item by its date and count; its questions are loaded only when it is opened (CAT-15, review finding 10)', async () => {
  const { gets } = server()
  render(<SessionProvider value={{ me, refresh: () => {} }}>{<Review views={{ finance: FinanceReview }} />}</SessionProvider>)
  await settled()
  expect(screen.getByText('3 payments to people on 2026-12-05: what were they for?')).toBeTruthy()
  expect(gets).not.toContain('/api/finance/review/q1/questions')
  fireEvent.click(screen.getByRole('button', { name: 'Answer what the payments of 2026-12-05 were for' }))
  await settled()
  expect(screen.getByText('What were these payments to people for?')).toBeTruthy()
})

test("one item asks about each person paid: their payments in words, the likeliest Categories as one-tap answers, and no Dismiss (CAT-13, CAT-15)", async () => {
  server()
  await opened()
  expect(screen.getByText('To Aarav Mehta: INR 500.00 on 2026-12-05, INR 700.00 on 2026-12-05.')).toBeTruthy()
  expect(screen.getByText('To Diya Sharma: INR 300.00 on 2026-12-05.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Aarav Mehta: Home & Family › Household help' })).toBeTruthy()
  expect(screen.getAllByRole('button', { name: /Pick another/ })).toHaveLength(2)
  expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
})

test('one tap answers the payments shown, for just these; choosing "always for this person" first sets their rule (CAT-14, review finding 3)', async () => {
  const { calls } = server()
  await opened()
  fireEvent.click(screen.getByRole('button', { name: 'Aarav Mehta: Home & Family › Household help' }))
  await settled()
  expect(calls).toHaveLength(1)
  expect(screen.queryByText(/To Aarav Mehta/)).toBeNull()
  const diya = screen.getByRole('radiogroup', { name: 'Diya Sharma: for which payments?' })
  // The choice is said in words, not by colour alone (APP-23).
  expect(within(diya).getByRole('radio', { name: 'Just this payment' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(within(diya).getByRole('radio', { name: 'Always for Diya Sharma' }))
  fireEvent.click(screen.getByRole('button', { name: 'Diya Sharma: Home & Family › Gifts & occasions' }))
  await settled()
  expect(calls).toHaveLength(2)
  expect(calls).toEqual([
    'POST /api/finance/review/q1 {"payeeId":"pa","paymentIds":["t1","t2"],"categoryId":"c1","always":false}',
    'POST /api/finance/review/q1 {"payeeId":"pd","paymentIds":["t3"],"categoryId":"c2","always":true}',
  ])
})

test('"Pick another" offers the whole list (CAT-13)', async () => {
  const { calls } = server()
  await opened()
  fireEvent.click(screen.getByRole('button', { name: 'Diya Sharma: Pick another' }))
  fireEvent.click(screen.getByRole('radio', { name: 'Education › Tuition & coaching' }))
  fireEvent.click(screen.getByRole('button', { name: 'Diya Sharma: Save this Category' }))
  await settled()
  expect(calls).toEqual(['POST /api/finance/review/q1 {"payeeId":"pd","paymentIds":["t3"],"categoryId":"c3","always":false}'])
})

test('an answer refused because it was answered meanwhile says so, and the questions and the list are loaded again (review finding 8)', async () => {
  const { gets } = server({ refuse: true })
  await opened()
  const listed = gets.filter((path) => path === '/api/review').length
  fireEvent.click(screen.getByRole('button', { name: 'Aarav Mehta: Home & Family › Household help' }))
  await settled()
  expect(screen.getByText('Not done: Those payments are no longer all asked about. Look at them again.')).toBeTruthy()
  // What it still asks is shown, and the bar's count follows the list.
  expect(gets.filter((path) => path === '/api/review').length).toBeGreaterThan(listed)
  expect(screen.queryByText(/To Aarav Mehta/)).toBeNull()
})
