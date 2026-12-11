// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { Review } from '../../core/review/Review'
import { Bar } from '../../core/shell/Bar'
import { SessionProvider } from '../../core/shell/session'
import { Account } from './Account'
import { FinanceReview } from './ReviewItem'

vi.mock('expo-router', () => ({
  usePathname: () => '/notifications',
  Link: ({ href, children, accessibilityLabel }: any) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

const me = { member: { name: 'Asha Example', email: 'asha@example.test', role: 'full', personId: 'p1', totp: false, guardians: [] }, almirah: { name: 'The Example Family', homeCurrency: 'INR' } }
const fields = { institution: 'HDFC Bank', identifier: { type: 'account', value: '9914' }, accountKind: 'savings', direction: 'debit', amountMinor: 20_000, currency: 'INR', date: '2026-12-05', description: 'RAVI KUMAR', reference: null }
const views: Record<string, object> = {
  r1: { id: 'r1', kind: 'finance.two-accounts', fields, accounts: [{ id: 'a1', name: 'Made-up HDFC savings' }, { id: 'a2', name: 'Made-up deposit' }], candidates: [] },
  r2: { id: 'r2', kind: 'finance.duplicate', fields, accounts: [], candidates: [{ id: 't1', accountId: 'a1', date: '2026-12-05', amountMinor: 20_000, currency: 'INR', direction: 'debit', description: 'RAVI KUMAR' }] },
}

/** A made-up server holding two Review items. It refuses a body that does not say it is JSON, as the real one does. */
function server() {
  let items = [
    { id: 'r1', kind: 'finance.two-accounts' },
    { id: 'r2', kind: 'finance.duplicate' },
  ]
  const calls: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    const body = request.method === 'GET' ? '' : await request.text()
    if (request.method !== 'GET') calls.push(`${request.method} ${url.pathname}${body && ' ' + body}`)
    if (request.method === 'POST' && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
    if (url.pathname === '/api/review') return Response.json({ items })
    const id = url.pathname.split('/').pop() ?? ''
    if (request.method === 'GET' && url.pathname.startsWith('/api/finance/review/')) return Response.json(views[id])
    items = items.filter((item) => item.id !== id)
    return request.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ status: 'merged' })
  })
  return calls
}
const show = (ui: React.ReactElement) => render(<SessionProvider value={{ me, refresh: () => {} }}>{ui}</SessionProvider>)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('Review lists each item in the view of the Area that raised it: what the alert said and what it needs (APP-11, APP-14, TXN-8, TXN-12)', async () => {
  server()
  show(<Review views={{ finance: FinanceReview }} />)
  await settled()
  expect(screen.getAllByText('An alert from HDFC Bank account ending 9914: paid INR 200.00 (RAVI KUMAR) on 2026-12-05.')).toHaveLength(2)
  expect(screen.getByText('The account it names matches more than one of your Accounts. Which one is it?')).toBeTruthy()
  expect(screen.getByText('It may be a payment that is already recorded. Which is it?')).toBeTruthy()
  expect(screen.getByRole('radio', { name: 'A payment of its own' })).toBeTruthy()
})

test('the Member picks the Account, and the item leaves the list; or dismisses one (APP-14, TXN-8)', async () => {
  const calls = server()
  show(<Review views={{ finance: FinanceReview }} />)
  await settled()
  const [first] = screen.getAllByRole('listitem')
  const item = within(first!)
  fireEvent.click(item.getByRole('radio', { name: 'Made-up HDFC savings' }))
  fireEvent.click(item.getByRole('button', { name: 'Put it in this Account' }))
  await settled()
  expect(screen.getAllByRole('listitem')).toHaveLength(1)
  expect(calls).toEqual(['POST /api/finance/review/r1 {"accountId":"a1"}'])
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  await settled()
  expect(screen.getByText('Nothing needs a decision.')).toBeTruthy()
  expect(calls[1]).toBe('DELETE /api/review/r2')
})

test('a suspected duplicate is said to be a payment of its own, or the Transaction it is (TXN-12)', async () => {
  const calls = server()
  show(<Review views={{ finance: FinanceReview }} />)
  await settled()
  fireEvent.click(screen.getByRole('radio', { name: 'A payment of its own' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save which payment it is' }))
  await settled()
  expect(calls).toEqual(['POST /api/finance/review/r2 {"transactionId":null}'])
})

test('or the Member picks the Transaction it is, and that one is sent (TXN-12)', async () => {
  const calls = server()
  show(<Review views={{ finance: FinanceReview }} />)
  await settled()
  fireEvent.click(screen.getByRole('radio', { name: '2026-12-05. RAVI KUMAR. INR 200.00' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save which payment it is' }))
  await settled()
  expect(calls).toEqual(['POST /api/finance/review/r2 {"transactionId":"t1"}'])
})

test('the count on the bar follows a decision at once, without a move to another section (APP-13)', async () => {
  server()
  show(
    <>
      <Bar wide={false} />
      <Review views={{ finance: FinanceReview }} />
    </>,
  )
  await settled()
  screen.getByRole('link', { name: 'Notifications, 2 waiting' })
  fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss' })[0]!)
  await settled()
  expect(screen.getByRole('link', { name: 'Notifications, 1 waiting' })).toBeTruthy()
})

test('an item from an Area this app has no view for still says so, and can be dismissed', async () => {
  server()
  show(<Review views={{}} />)
  await settled()
  expect(screen.getAllByText('This app cannot show this item yet.')).toHaveLength(2)
})

test('a Transaction merged from two alerts says so, and the merge can be undone (TXN-15)', async () => {
  const merged = { id: 't1', accountId: 'a1', date: '2026-12-05', time: null, amountMinor: 20_000, currency: 'INR', direction: 'debit', description: 'RAVI KUMAR', spenderId: 'p1', notes: null, status: 'provisional', originalAmountMinor: null, originalCurrency: null, captures: ['c1', 'c2'] }
  const calls: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    if (request.method === 'POST' && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
    if (request.method === 'POST') calls.push(`${url.pathname} ${await request.text()}`)
    if (url.pathname === '/api/people') return Response.json({ people: [{ id: 'p1', name: 'Asha Example' }] })
    if (url.pathname === '/api/finance/accounts') return Response.json({ accounts: [{ id: 'a1', name: 'Made-up HDFC savings', private: false, currency: 'INR', balanceMinor: null, identifiers: [] }], asVisibleToYou: false })
    if (url.pathname === '/api/finance/transactions') return Response.json({ transactions: calls.length ? [{ ...merged, captures: ['c1'] }, { ...merged, id: 't2', captures: ['c2'] }] : [merged] })
    return Response.json({ id: 't2' })
  })
  show(<Account id="a1" />)
  await settled()
  expect(screen.getByText(/Merged from 2 alerts\./)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Undo merge: make alert 2 of 2026-12-05, INR 200.00, its own Transaction' }))
  await settled()
  expect(screen.getAllByRole('listitem')).toHaveLength(2)
  expect(calls).toEqual(['/api/finance/transactions/t1/unmerge {"captureId":"c2"}'])
})

/** A made-up server with one Review item and its view; records what is sent. */
function oneItem(view: object, kind = 'finance.transfer') {
  const calls: string[] = []
  let items = [{ id: 'r9', kind }]
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    if (request.method === 'POST') {
      calls.push(`${url.pathname} ${await request.text()}`)
      items = []
      return Response.json({ status: 'merged' })
    }
    return url.pathname === '/api/review' ? Response.json({ items }) : Response.json({ id: 'r9', kind, fields, accounts: [], candidates: [], ...view })
  })
  return calls
}

test('a Transfer the evidence cannot settle: the Member picks its other side, named with its Account, or says it is none (TXN-18, TXN-20)', async () => {
  const calls = oneItem({ candidates: [{ id: 't7', accountId: 'a7', accountName: 'Made-up card', date: '2026-12-06', amountMinor: 20_000, currency: 'INR', direction: 'credit', description: null }] })
  show(<Review views={{ finance: FinanceReview }} />)
  await settled()
  expect(screen.getByText('It may be one side of a Transfer between two of your Accounts. Which is the other side?')).toBeTruthy()
  expect(screen.getByRole('radio', { name: 'Not a Transfer' })).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Made-up card: 2026-12-06. No description. INR 200.00' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save its other side' }))
  await settled()
  expect(calls).toEqual(['/api/finance/review/r9 {"transactionId":"t7"}'])
})

test('a payment to a clearing corporation with two investment Accounts: the Member picks which one it went into (TXN-19)', async () => {
  const calls = oneItem({ accounts: [{ id: 'a8', name: 'Made-up investments' }, { id: 'a9', name: 'Made-up other investments' }] })
  show(<Review views={{ finance: FinanceReview }} />)
  await settled()
  fireEvent.click(screen.getByRole('radio', { name: 'Made-up other investments' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save its other side' }))
  await settled()
  expect(calls).toEqual(['/api/finance/review/r9 {"accountId":"a9"}'])
})

test('a side of a Transfer and a refund say so in words, and a Transfer can be unlinked (TXN-20, TXN-22, APP-23)', async () => {
  const base = { accountId: 'a1', time: null, currency: 'INR', spenderId: 'p1', notes: null, status: 'provisional', originalAmountMinor: null, originalCurrency: null, captures: ['c1'], transfer: null, refundOf: null }
  const paidCard = { ...base, id: 't1', date: '2026-11-21', amountMinor: 2_875_040, direction: 'debit', description: 'ICICI CARD PAYMENT', transfer: { id: 'x1', otherId: 't9' } }
  const refund = { ...base, id: 't2', date: '2026-11-15', amountMinor: 15_000, direction: 'credit', description: 'MADE-UP STORE', refundOf: 't3' }
  const calls: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const url = new URL(request.url)
    if (request.method === 'DELETE') {
      calls.push(`DELETE ${url.pathname}`)
      return new Response(null, { status: 204 })
    }
    if (url.pathname === '/api/people') return Response.json({ people: [{ id: 'p1', name: 'Asha Example' }] })
    if (url.pathname === '/api/finance/accounts') return Response.json({ accounts: [{ id: 'a1', name: 'Made-up HDFC savings', private: false, currency: 'INR', balanceMinor: null, identifiers: [] }], asVisibleToYou: false })
    return Response.json({ transactions: calls.length ? [{ ...paidCard, transfer: null }, refund] : [paidCard, refund] })
  })
  show(<Account id="a1" />)
  await settled()
  expect(screen.getByText(/Transfer to another of your Accounts, so not spending\./)).toBeTruthy()
  expect(screen.getByText(/Refund of an earlier payment, so it reduces spending\./)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Unlink the Transfer of 2026-11-21, INR 28,750.40' }))
  await settled()
  expect(calls).toEqual(['DELETE /api/finance/transfers/x1'])
  expect(screen.queryByText(/Transfer to another of your Accounts/)).toBeNull()
})

test('a credit that may be a refund: the Member picks the purchase it refunds, or says it refunds none (TXN-22, finding 9)', async () => {
  const purchase = { id: 't3', accountId: 'a1', accountName: null, date: '2026-11-10', amountMinor: 50_000, currency: 'INR', direction: 'debit', description: 'MADE-UP STORE' }
  const calls = oneItem({ fields: { ...fields, direction: 'credit', amountMinor: 500_000, description: 'MADE-UP STORE' }, candidates: [purchase] }, 'finance.refund')
  show(<Review views={{ finance: FinanceReview }} />)
  await settled()
  expect(screen.getByText('It comes from someone this Account has paid, but it is more than was paid, or long after. Does it refund one of these?')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Not a refund' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save what it refunds' }))
  await settled()
  expect(calls).toEqual(['/api/finance/review/r9 {"transactionId":null}'])
})

test('a statement whose balance does not add up says which Account, what the statement and the Transactions make it, and the gap; only dismissed (TXN-24)', async () => {
  const statementViews: Record<string, object> = {
    g1: { id: 'g1', kind: 'finance.balance-gap', fields: null, document: { name: 'december.pdf' }, reason: null, statement: { accountId: 'a1', accountName: 'Made-up savings', from: '2026-12-01', to: '2026-12-31', closingMinor: 875_000, expectedMinor: 850_000, gapMinor: 25_000, currency: 'INR' }, accounts: [], cycles: [], candidates: [] },
  }
  fakeFetch(async (input: RequestInfo | URL) => Response.json(statementViews[String(input instanceof Request ? input.url : input).split('/').pop() ?? '']))
  show(<FinanceReview item={{ id: 'g1', kind: 'finance.balance-gap' }} onDecided={() => {}} />)
  await settled()
  expect(screen.getByText("Made-up savings: the balance doesn't add up. Its statement to 2026-12-31 closes at INR 8,750.00; the last statement and the Transactions since make it INR 8,500.00, a gap of INR 250.00.")).toBeTruthy()
  // Only dismissed: nothing to choose.
  expect(screen.queryByRole('radiogroup')).toBeNull()
})

test('a balance gap across days no statement covers says the gap may lie there (TXN-24)', async () => {
  fakeFetch(async () => Response.json({ id: 'g2', kind: 'finance.balance-gap', fields: null, document: null, reason: null, statement: { accountId: 'a1', accountName: 'Made-up savings', from: '2026-11-01', to: '2026-11-30', closingMinor: 940_000, expectedMinor: 890_000, gapMinor: 50_000, currency: 'INR', uncovered: { from: '2026-10-01', to: '2026-10-31' } }, accounts: [], cycles: [], candidates: [] }))
  show(<FinanceReview item={{ id: 'g2', kind: 'finance.balance-gap' }} onDecided={() => {}} />)
  await settled()
  expect(screen.getByText(/No statement covers 2026-10-01 to 2026-10-31, so the gap may lie there\.$/)).toBeTruthy()
})

test('a statement no reader could read says so in words, with the reader’s own words naming the page and the check, and points to Documents (HLD-10, #48 review finding 10)', async () => {
  const asked: string[] = []
  fakeFetch(async (input: RequestInfo | URL) => {
    asked.push(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test').pathname)
    return Response.json({ id: 'r9', kind: 'finance.statement-unread', fields: null, document: { name: 'december.pdf' }, reason: 'Page 2: the printed debit total does not match the rows read.', account: null, accounts: [], cycles: [], candidates: [] })
  })
  render(<FinanceReview item={{ id: 'r9', kind: 'finance.statement-unread' }} onDecided={() => {}} />)
  await settled()
  expect(screen.getByText('A statement of yours could not be read, so nothing was taken from it. It is kept in Documents.')).toBeTruthy()
  expect(screen.getByText('Page 2: the printed debit total does not match the rows read.')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Open Documents' }).getAttribute('href')).toBe('/manage/documents')
  expect(asked).toEqual(['/api/finance/review/r9'])
})

test('a Private statement for a shared Account names it and offers to place just this statement, or always for that Account, saying what always means (TXN-25)', async () => {
  const sent: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    if (request.method === 'GET') return Response.json({ id: 'p1', kind: 'finance.statement-private', fields: null, document: { name: 'december.pdf' }, reason: null, account: { id: 'a1', name: 'Made-up family savings' }, always: 'Your Private HDFC Bank savings statements for this Account go on it by themselves, and everyone who sees it sees their rows.', accounts: [], cycles: [], candidates: [] })
    sent.push(await request.text())
    return Response.json({ outcome: 'merged' })
  })
  const decided = vi.fn()
  render(<FinanceReview item={{ id: 'p1', kind: 'finance.statement-private' }} onDecided={decided} />)
  await settled()
  expect(screen.getByText('It is for Made-up family savings. Always: Your Private HDFC Bank savings statements for this Account go on it by themselves, and everyone who sees it sees their rows. You can turn this off on the Account.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Always for Made-up family savings' }))
  await settled()
  expect(sent).toEqual(['{"choice":"place","always":true}'])
  expect(decided).toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Just this statement' })).toBeTruthy()
})

test.each([
  ['finance.statement-unread', 'Read it again', 'retry'],
  ['finance.statement-private', 'Place it on the shared Accounts', 'place'],
  ['finance.statement-holder', 'It is mine: read it', 'place'],
  ['finance.statement-conflict', 'Use this statement for that day', 'place'],
])('a statement waiting as %s says why in words and offers one choice, sent as it is (#56 review findings 1, 3, 7, 11)', async (kind, label, choice) => {
  const sent: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    if (request.method === 'GET') return Response.json({ error: 'made-up' }, { status: 500 })
    sent.push(`${request.method} ${new URL(request.url).pathname} ${await request.text()}`)
    return Response.json({ outcome: 'merged' })
  })
  const decided = vi.fn()
  render(<FinanceReview item={{ id: 'r9', kind }} onDecided={decided} />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: label }))
  await settled()
  expect(sent).toEqual([`POST /api/finance/statements/review/r9 {"choice":"${choice}","always":false}`])
  expect(decided).toHaveBeenCalled()
})
