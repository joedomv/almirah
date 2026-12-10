// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { SessionProvider } from '../../core/shell/session'
import { Account } from './Account'
import { Categories } from './Categories'
import { FinanceReview } from './ReviewItem'

// Payees and Categories on screen (CAT-8, CAT-9, CAT-10, CAT-5, APP-23). Every name and amount is made up.

vi.mock('expo-router', () => ({ Link: ({ children }: any) => <>{children}</> }))

const me = { member: { name: 'Asha Example', email: 'asha@example.test', role: 'full', personId: 'p1', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
const categories = [
  { id: 'g1', name: 'Food & Dining', parentId: null, kind: 'expense', builtIn: true },
  { id: 'c1', name: 'Food & Dining › Food delivery', parentId: 'g1', kind: 'expense', builtIn: true },
  { id: 'c2', name: 'Food & Dining › Groceries', parentId: 'g1', kind: 'expense', builtIn: true },
]
const transaction = {
  id: 't1', accountId: 'a1', date: '2026-12-05', time: null, amountMinor: 1_250_000, currency: 'INR', direction: 'debit', description: 'SAMPLE FOODS 12', spenderId: 'p1', notes: null, status: 'provisional',
  originalAmountMinor: null, originalCurrency: null, captures: ['k1'], transfer: null, refundOf: null,
  payee: { id: 'y1', name: 'Sample Foods', kind: 'business' }, category: { id: 'c1', name: 'Food & Dining › Food delivery', suggested: true },
}

/** A made-up server; every request that changes something is recorded with its JSON body. */
function server() {
  const calls: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const path = new URL(request.url).pathname
    if (request.method !== 'GET') {
      const body = await request.text()
      if (body && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
      calls.push(`${request.method} ${path}${body && ' ' + body}`)
      return Response.json({ ok: true, id: 'c9', status: 'merged' }, { status: request.method === 'POST' && path.endsWith('categories') ? 201 : 200 })
    }
    if (path === '/api/finance/accounts') return Response.json({ accounts: [{ id: 'a1', name: 'Made-up savings', private: false, currency: 'INR', balanceMinor: null, identifiers: [] }], asVisibleToYou: false })
    if (path === '/api/people') return Response.json({ people: [{ id: 'p1', name: 'Asha Example' }] })
    if (path === '/api/finance/transactions') return Response.json({ transactions: [transaction] })
    if (path === '/api/finance/categories') return Response.json({ categories })
    if (path === '/api/finance/review/r1') return Response.json({ id: 'r1', kind: 'finance.category', fields: { institution: 'HDFC Bank', identifier: null, direction: 'debit', amountMinor: 1_250_000, currency: 'INR', date: '2026-12-05', description: 'SAMPLE FOODS 12' }, accounts: [], candidates: [], transaction: { ...transaction, payee: 'Sample Foods' }, categories })
    return Response.json({ error: 'not found' }, { status: 404 })
  })
  return calls
}
const show = (ui: React.ReactElement) => render(<SessionProvider value={{ me, refresh: () => {} }}>{ui}</SessionProvider>)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('a Transaction shows its Payee and its Category, saying in words that it was suggested; a change can be always for its Payee (CAT-8, CAT-9, APP-23)', async () => {
  const calls = server()
  show(<Account id="a1" />)
  await settled()
  const [row] = within(screen.getByRole('list', { name: 'Transactions' })).getAllByRole('listitem')
  expect(row!.textContent).toContain('Payee: Sample Foods. Category: Food & Dining › Food delivery, suggested.')
  fireEvent.click(within(row!).getByRole('button', { name: 'Change the Category of 2026-12-05, INR 12,500.00' }))
  await settled()
  fireEvent.click(screen.getByRole('radio', { name: 'Food & Dining › Groceries' }))
  fireEvent.click(screen.getByRole('switch', { name: 'Always for Sample Foods' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save the Category' }))
  await settled()
  expect(calls).toEqual(['PATCH /api/finance/transactions/t1 {"categoryId":"c2","always":true}'])
})

test('a large suggested Category in Review is kept or changed with one choice (CAT-10)', async () => {
  const calls = server()
  const onDecided = vi.fn()
  show(<FinanceReview item={{ id: 'r1', kind: 'finance.category' }} onDecided={onDecided} />)
  await settled()
  expect(screen.getByText('Its Category, Food & Dining › Food delivery, was suggested, and it is a large amount. Which Category is it?')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Food & Dining › Food delivery' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save the Category' }))
  await settled()
  expect(calls).toEqual(['POST /api/finance/review/r1 {"categoryId":"c1","always":false}'])
  expect(onDecided).toHaveBeenCalled()
})

test('Manage → Categories lists the groups and their Categories, adds one under a group, and deletes one (CAT-5, CAT-11)', async () => {
  const calls = server()
  show(<Categories />)
  await settled()
  const items = within(screen.getByRole('list', { name: 'Categories' })).getAllByRole('listitem')
  expect(items.map((item) => item.textContent?.split('Rename')[0])).toEqual(['Food & Dining', 'Food & Dining › Food delivery', 'Food & Dining › Groceries'])
  fireEvent.change(screen.getByLabelText('New Category'), { target: { value: 'Made-up sweets' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Under Food & Dining' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add the Category' }))
  await settled()
  expect(calls).toEqual(['POST /api/finance/categories {"name":"Made-up sweets","parentId":"g1"}'])
  fireEvent.click(screen.getByRole('button', { name: 'Delete Food & Dining › Groceries' }))
  await settled()
  expect(calls[1]).toBe('DELETE /api/finance/categories/c2')
})
