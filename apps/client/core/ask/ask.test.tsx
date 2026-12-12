// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { Ask } from './Ask'

// The Ask screen (ASK-1, ASK-2, ASK-12, ASK-13, ASK-17, ASK-18, APP-23). Every name and amount is made up.

vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: any) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

const link = { table: 'account', id: 'a1', title: 'Made-up savings', path: '/manage/account?id=a1' }

/** A made-up server: Ask's switch, the conversations it keeps, and answers. Records what was sent. */
function server({ on = true } = {}) {
  const state = { on, conversations: [] as { id: string; title: string; messages: { question: string; answer: string; links: (typeof link)[] }[] }[] }
  const sent: { method: string; path: string; body: any }[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), 'http://almirah.test'), init)
    const path = new URL(request.url).pathname
    const body = request.method === 'GET' || request.method === 'DELETE' ? undefined : await request.json()
    sent.push({ method: request.method, path, body })
    if (path === '/api/ask/ai') {
      if (request.method === 'PUT') state.on = body.on
      return Response.json({ on: state.on })
    }
    if (path === '/api/ask/conversations' && request.method === 'GET') return Response.json({ conversations: state.conversations })
    if (path === '/api/ask/conversations' && request.method === 'DELETE') {
      state.conversations = []
      return new Response(null, { status: 204 })
    }
    if (path.startsWith('/api/ask/conversations/')) {
      state.conversations = state.conversations.filter((c) => c.id !== path.split('/').pop())
      return new Response(null, { status: 204 })
    }
    if (path === '/api/ask' && request.method === 'POST') {
      const answer = 'You spent ₹1,000.00 in December 2026. As visible to you.'
      state.conversations = [{ id: 'c1', title: body.question, messages: [{ question: body.question, answer, links: [link] }] }]
      return Response.json({ conversationId: 'c1', answer, verified: true, links: [link], steps: [{ tool: 'spending_summary', input: { scope: 'almirah' }, result: { total: '₹1,000.00' } }], asVisibleToYou: true })
    }
    return Response.json({ error: 'made-up: not found' }, { status: 404 })
  })
  return sent
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('a Member asks a question and reads the answer, the records it used as links, and how it was got (ASK-1, ASK-12, ASK-13)', async () => {
  const sent = server()
  render(<Ask />)
  await settled()
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'How much did we spend in December?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
  await settled()
  expect(screen.getByText('You spent ₹1,000.00 in December 2026. As visible to you.')).toBeTruthy()
  expect(sent.find((request) => request.method === 'POST')?.body).toEqual({ question: 'How much did we spend in December?' })
  const used = screen.getByRole('list', { name: 'Records this answer used' })
  expect(within(used).getByRole('link', { name: 'Account: Made-up savings' }).getAttribute('href')).toBe('/manage/account?id=a1')
  fireEvent.click(screen.getByRole('button', { name: 'How I got this' }))
  expect(within(screen.getByRole('list', { name: 'How I got this' })).getByText(/spending summary.*₹1,000\.00/)).toBeTruthy()
  // Kept in past conversations; the next question continues it.
  await settled()
  expect(screen.getByText('You asked: How much did we spend in December?')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'And in November?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
  await settled()
  expect(sent.filter((request) => request.method === 'POST').at(-1)?.body).toEqual({ question: 'And in November?', conversationId: 'c1' })
})

test('"Ask about this" sends the record with the first question (ASK-2)', async () => {
  const sent = server()
  render(<Ask about={{ table: 'transaction', id: 't1' }} />)
  await settled()
  expect(screen.getByText('Asking about this Transaction.')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'What was this?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
  await settled()
  expect(sent.find((request) => request.method === 'POST')?.body).toEqual({ question: 'What was this?', about: { table: 'transaction', id: 't1' } })
})

test('with AI off, the screen says so and offers no question box; the Member can turn it on (ASK-17, APP-23)', async () => {
  const sent = server({ on: false })
  render(<Ask />)
  await settled()
  expect(screen.getByText(/AI is off for you, so Ask sends nothing/)).toBeTruthy()
  expect(screen.queryByLabelText('Your question')).toBeNull()
  const toggle = screen.getByRole('switch', { name: 'Use AI for my questions' })
  expect(toggle.getAttribute('aria-checked')).toBe('false')
  fireEvent.click(toggle)
  await settled()
  expect(screen.getByLabelText('Your question')).toBeTruthy()
  expect(sent.some((request) => request.method === 'POST')).toBe(false)
})

test('a past conversation can be deleted, or all of them (ASK-18)', async () => {
  const sent = server()
  render(<Ask />)
  await settled()
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'A made-up question?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Delete “A made-up question?”' }))
  await settled()
  expect(screen.getByText('No conversations yet.')).toBeTruthy()
  expect(sent.some((request) => request.method === 'DELETE' && request.path === '/api/ask/conversations/c1')).toBe(true)
})

test('beside the question box, the Member is told what is sent and what deleting does (review findings 5, 13)', async () => {
  server()
  render(<Ask />)
  await settled()
  expect(screen.getByText(/What you type is sent to the AI model as you typed it, names included/)).toBeTruthy()
  expect(screen.getByText(/Deleting a conversation removes it from the Almirah's live database; backup Snapshots made before then still hold it until they age out\./)).toBeTruthy()
})

test('"How I got this" reads as labelled sentences, not JSON (review finding 15)', async () => {
  server()
  render(<Ask />)
  await settled()
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'How much?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'How I got this' }))
  const [step] = within(screen.getByRole('list', { name: 'How I got this' })).getAllByRole('listitem')
  expect(step!.textContent).toBe('Step 1: spending summary. Asked for: scope almirah. Result: total ₹1,000.00.')
  expect(step!.textContent).not.toMatch(/[{}"]/)
})
