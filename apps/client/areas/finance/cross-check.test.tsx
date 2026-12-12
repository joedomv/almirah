// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { Review } from '../../core/review/Review'
import { FinanceReview } from './ReviewItem'

// HLD-25, HLD-28, APP-23: a Cross-check difference shows both figures in words; a holding INDmoney lists that matched
// nothing, or several, is matched by the Member, once.

vi.mock('expo-router', () => ({ Link: ({ children }: { children: unknown }) => children }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const differs = { id: 'c1', name: 'Made-up Flexi Cap Fund Direct Growth', assetType: 'MF', status: 'differs', checkedOn: '2026-03-04', chosen: false, theirs: { units: '99.5', valueMinor: 1_234_567 }, ours: { units: '100.500', valueMinor: 1_234_567 }, itemId: 'i1' }
const unmatched = { id: 'c2', name: 'Made-up Index Fund', assetType: 'MF', status: 'unmatched', checkedOn: '2026-03-04', chosen: false, theirs: { units: '5', valueMinor: 500_000 }, ours: null, itemId: 'i2' }
const choices = [
  { id: 'h1', name: 'MADE-UP INDEX FUND - DIRECT PLAN (Made-up demat one)', for: 'MF' },
  { id: 'h2', name: 'MADE-UP SHARES LIMITED (Made-up demat one)', for: 'IND_STOCK' },
  { id: 'a1', name: 'Made-up EPF', for: 'balance' },
]

function server(items: { id: string; kind: string }[]) {
  const posted: { path: string; body: unknown }[] = []
  fakeFetch(async (input, init) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const path = new URL(request.url).pathname
    if (path === '/api/review') return Response.json({ items })
    if (path === '/api/finance/review/i3') return Response.json({ id: 'i3', kind: 'finance.statement-private', source: 'indmoney', fields: null, document: null, reason: null, account: { id: 'a1', name: 'Made-up EPF' }, always: 'Your Private INDmoney values for this Account go on it by themselves, and everyone who sees it sees their rows.' })
    if (path === '/api/finance/cross-checks') return Response.json({ checks: [differs, unmatched], choices })
    if (request.method === 'POST') {
      posted.push({ path, body: await request.json() })
      return Response.json({ chosen: true })
    }
    return Response.json({ error: 'made-up server: no such route' }, { status: 404 })
  })
  return posted
}

test('a difference shows INDmoney\'s figures and the Almirah\'s, in words, and can be dismissed', async () => {
  server([{ id: 'i1', kind: 'finance.cross-check' }])
  render(<Review views={{ finance: FinanceReview }} />)
  await settled()
  expect(screen.getByText('INDmoney and the Almirah differ on Made-up Flexi Cap Fund Direct Growth. INDmoney: 99.5 units, worth INR 12,345.67. The Almirah: 100.500 units, worth INR 12,345.67. Nothing was changed: check the statement or your trades.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy()
})

test('a holding that could not be matched: the Member picks one of their own Holdings, or says it is not in the Almirah', async () => {
  const posted = server([{ id: 'i2', kind: 'finance.cross-check-unmatched' }])
  render(<Review views={{ finance: FinanceReview }} />)
  await settled()
  expect(screen.getByText(/Made-up Index Fund, which INDmoney lists with 5 units, worth INR 5,000.00, could not be matched/)).toBeTruthy()
  const group = screen.getByRole('radiogroup', { name: 'Which of your Holdings is Made-up Index Fund?' })
  // Only Holdings of the same kind are offered for a fund: no shares, no retirement Accounts (#59 review finding 11).
  expect(group.textContent).not.toContain('Made-up EPF')
  expect(group.textContent).not.toContain('MADE-UP SHARES')
  fireEvent.click(screen.getByRole('radio', { name: 'MADE-UP INDEX FUND - DIRECT PLAN (Made-up demat one)' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save this match' }))
  await settled()
  expect(posted).toEqual([{ path: '/api/finance/cross-checks/c2', body: { targetId: 'h1' } }])
})

test('"not in the Almirah" is a choice too', async () => {
  const posted = server([{ id: 'i2', kind: 'finance.cross-check-unmatched' }])
  render(<Review views={{ finance: FinanceReview }} />)
  await settled()
  fireEvent.click(screen.getByRole('radio', { name: 'Not in the Almirah: leave it unchecked' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save this match' }))
  await settled()
  expect(posted).toEqual([{ path: '/api/finance/cross-checks/c2', body: { targetId: null } }])
})

test('an INDmoney value for an Account others see waits, said as INDmoney\'s, with "just this value" or "always" (#59 review finding 3)', async () => {
  server([{ id: 'i3', kind: 'finance.statement-private' }])
  render(<Review views={{ finance: FinanceReview }} />)
  await settled()
  expect(screen.getByText('INDmoney gave a value for an Account others see, so it was not kept. Keeping it shows it to everyone who sees that Account.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Just this value' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Always for Made-up EPF' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Open Documents' })).toBeNull()
})
