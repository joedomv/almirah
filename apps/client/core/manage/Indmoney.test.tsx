// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { Review } from '../review/Review'
import { Indmoney } from './Indmoney'
import { SourcesReview } from './Sources'

// HLD-23, HLD-27, APP-23: a Member's own INDmoney on Manage → Sources, and the two items about the connection itself.

vi.mock('expo-router', () => ({
  Link: ({ href, children, accessibilityLabel }: { href: string; children: React.ReactNode; accessibilityLabel?: string }) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const SHARES = 'Once a day the Almirah reads your INDmoney holdings (made-up words).'
const consent = 'https://mcp.indmoney.com/authorize?state=made-up'

function server(start: { connection: { status: string; checkedAt: number | null } | null; pending: string | null }) {
  let state = start
  const calls: string[] = []
  fakeFetch(async (input, init) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const path = new URL(request.url).pathname
    calls.push(`${request.method} ${path}${request.method === 'POST' && path.endsWith('/confirm') ? ` ${await request.text()}` : ''}`)
    if (request.method === 'GET' && path === '/api/sources/indmoney') return Response.json({ ...state, shares: SHARES, redirectUri: 'https://almirah.example.test/api/sources/indmoney/callback' })
    if (path === '/api/sources/indmoney/connect') return Response.json({ url: consent })
    if (path === '/api/sources/indmoney/confirm') {
      state = { connection: { status: 'connected', checkedAt: null }, pending: null }
      return Response.json({ connected: true })
    }
    if (path === '/api/sources/indmoney/pending') {
      state = { ...state, pending: null }
      return new Response(null, { status: 204 })
    }
    if (request.method === 'DELETE' && path === '/api/sources/indmoney') {
      state = { connection: { status: 'disconnected', checkedAt: null }, pending: null }
      return new Response(null, { status: 204 })
    }
    return Response.json({ error: 'made-up server: no such route' }, { status: 404 })
  })
  return calls
}

test('not connected: says it is optional, and connecting opens INDmoney\'s sign-in', async () => {
  server({ connection: null, pending: null })
  const open = vi.fn()
  render(<Indmoney open={open} />)
  await settled()
  expect(screen.getByText(/Your INDmoney is not connected/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Connect my INDmoney' }))
  await settled()
  expect(open).toHaveBeenCalledWith(consent)
})

test('back from INDmoney: the confirm step says what will be shared, and only confirming connects it', async () => {
  const calls = server({ connection: null, pending: 'made-up-attempt' })
  render(<Indmoney open={vi.fn()} />)
  await settled()
  const waiting = screen.getByRole('group', { name: 'INDmoney sign-in waiting to be connected' })
  expect(waiting.textContent).toContain(SHARES)
  fireEvent.click(screen.getByRole('button', { name: 'Connect this INDmoney account' }))
  await settled()
  expect(calls).toContain('POST /api/sources/indmoney/confirm {"attempt":"made-up-attempt"}')
  expect(screen.getByText('INDmoney: connected. Not checked yet.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect my INDmoney' }))
  await settled()
  expect(calls).toContain('DELETE /api/sources/indmoney')
  expect(screen.getByText(/Your INDmoney is not connected/)).toBeTruthy()
})

test('refused by INDmoney: says so in words and offers to reconnect (HLD-27)', async () => {
  server({ connection: { status: 'rejected', checkedAt: null }, pending: null })
  render(<Indmoney open={vi.fn()} />)
  await settled()
  expect(screen.getByText('INDmoney no longer accepts this connection, so your holdings are not being checked. Reconnect INDmoney.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Reconnect INDmoney' })).toBeTruthy()
})

test('a sign-in that failed says so', async () => {
  server({ connection: null, pending: null })
  render(<Indmoney open={vi.fn()} outcome="failed" />)
  await settled()
  expect(screen.getByRole('alert').textContent).toBe('INDmoney could not be connected. Try again.')
})

test('"Reconnect INDmoney" and an unreadable answer are said in words in Notifications', async () => {
  fakeFetch(async () => Response.json({ items: [{ id: 'r1', kind: 'sources.indmoney-reconnect' }, { id: 'r2', kind: 'sources.indmoney-unreadable' }] }))
  render(<Review views={{ sources: SourcesReview }} />)
  await settled()
  expect(screen.getByText('INDmoney no longer accepts your connection, so your holdings are not being checked.')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Reconnect INDmoney' }).getAttribute('href')).toBe('/manage/sources')
  expect(screen.getByText("INDmoney's answer could not be read, so your holdings were not checked. The Almirah tries again tomorrow.")).toBeTruthy()
})
