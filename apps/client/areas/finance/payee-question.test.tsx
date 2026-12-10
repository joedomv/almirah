// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { Review } from '../../core/review/Review'
import { SessionProvider } from '../../core/shell/session'
import { FinanceReview } from './ReviewItem'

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

/** A made-up server holding one question item. It refuses a body that does not say it is JSON, as the real one does. */
function server() {
  const calls: string[] = []
  let answered: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    if (request.method === 'POST' && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
    if (url.pathname === '/api/review') return Response.json({ items: [{ id: 'q1', kind: 'finance.payee-question' }] })
    if (request.method === 'GET') return Response.json({ ...view, questions: view.questions.filter((q) => !answered.includes(q.payee.id)) })
    const body = await request.text()
    calls.push(`${request.method} ${url.pathname} ${body}`)
    answered = [...answered, JSON.parse(body).payeeId]
    return Response.json({ status: 'merged' })
  })
  return calls
}
const show = () => render(<SessionProvider value={{ me, refresh: () => {} }}>{<Review views={{ finance: FinanceReview }} />}</SessionProvider>)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test("one item asks about each person paid: their payments in words, the likeliest Categories as one-tap answers, and no Dismiss (CAT-13, CAT-15)", async () => {
  server()
  show()
  expect(await screen.findByText('What were these payments to people for?')).toBeTruthy()
  expect(screen.getByText('To Aarav Mehta: INR 500.00 on 2026-12-05, INR 700.00 on 2026-12-05.')).toBeTruthy()
  expect(screen.getByText('To Diya Sharma: INR 300.00 on 2026-12-05.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Aarav Mehta: Home & Family › Household help' })).toBeTruthy()
  expect(screen.getAllByRole('button', { name: /Pick another/ })).toHaveLength(2)
  expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
})

test('one tap answers for just these payments; choosing "always for this person" first sets their rule (CAT-14)', async () => {
  const calls = server()
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'Aarav Mehta: Home & Family › Household help' }))
  await vi.waitFor(() => expect(screen.queryByText(/To Aarav Mehta/)).toBeNull())
  const diya = screen.getByRole('radiogroup', { name: 'Diya Sharma: for which payments?' })
  // The choice is said in words, not by colour alone (APP-23).
  expect(within(diya).getByRole('radio', { name: 'Just this payment' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(within(diya).getByRole('radio', { name: 'Always for Diya Sharma' }))
  fireEvent.click(screen.getByRole('button', { name: 'Diya Sharma: Home & Family › Gifts & occasions' }))
  await vi.waitFor(() => expect(calls).toHaveLength(2))
  expect(calls).toEqual([
    'POST /api/finance/review/q1 {"payeeId":"pa","categoryId":"c1","always":false}',
    'POST /api/finance/review/q1 {"payeeId":"pd","categoryId":"c2","always":true}',
  ])
})

test('"Pick another" offers the whole list (CAT-13)', async () => {
  const calls = server()
  show()
  fireEvent.click(await screen.findByRole('button', { name: 'Diya Sharma: Pick another' }))
  fireEvent.click(screen.getByRole('radio', { name: 'Education › Tuition & coaching' }))
  fireEvent.click(screen.getByRole('button', { name: 'Diya Sharma: Save this Category' }))
  await vi.waitFor(() => expect(calls).toEqual(['POST /api/finance/review/q1 {"payeeId":"pd","categoryId":"c3","always":false}']))
})
