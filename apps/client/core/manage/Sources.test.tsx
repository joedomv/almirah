// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { Review } from '../review/Review'
import { GmailNotice, SenderReview, Sources } from './Sources'

vi.mock('expo-router', () => ({
  // Like the real Link on the web: an anchor that keeps its label.
  Link: ({ href, children, accessibilityLabel }: { href: string; children: React.ReactNode; accessibilityLabel?: string }) => (
    <a href={href} aria-label={accessibilityLabel}>
      {children}
    </a>
  ),
}))

const asha = { personId: 'p1', name: 'Asha Example', address: 'asha@example.test', status: 'connected', testingClient: false }
const ravi = { personId: 'p2', name: 'Ravi Example', address: 'ravi@example.test', status: 'rejected', testingClient: true }
const hdfc = { name: 'HDFC Bank', address: 'hdfcbank.net', area: 'finance' }
const consent = 'https://accounts.google.com/o/oauth2/v2/auth?state=made-up'

/** A made-up server with Sources' endpoints. */
function server({ connections = [asha], clientSet = true, senders = [] as (Record<string, unknown> & { subjects?: { id: string }[] })[], builtIn = [hdfc], pending = null as string | null, discovery = true, found = [] as (typeof hdfc & { count: number; earliest: number })[], backupsFirst = false, stopped = null as string | null } = {}) {
  const calls: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const path = new URL(request.url).pathname
    const body = ['POST', 'PUT', 'PATCH'].includes(request.method) ? await request.text() : ''
    calls.push(`${request.method} ${path}${body ? ' ' + body : ''}`)
    if (body && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
    if (request.method === 'GET' && path === '/api/sources/gmail') return Response.json({ connections, stopped, pending, clientSet, redirectUri: 'https://almirah.example.ts.net/api/sources/gmail/callback' })
    if (request.method === 'GET' && path === '/api/sources/senders') return Response.json({ senders, builtIn })
    if (request.method === 'GET' && path === '/api/sources/indmoney') return Response.json({ connection: null, pending: null, shares: 'Made-up words.', redirectUri: 'https://almirah.example.ts.net/api/sources/indmoney/callback' })
    if (request.method === 'GET' && path === '/api/sources/gmail/found') return Response.json({ found: found.filter((f) => builtIn.some((b) => b.address === f.address)) })
    // APP-26: the server's refusal until backups are chosen.
    const notYet = { error: 'No Source can be connected, and nothing uploaded, before backups are set up: a Full Member must choose a backup target in Manage → Backups, or choose "later" there.', needs: 'backups' }
    if (backupsFirst && (path === '/api/sources/gmail/connect' || path === '/api/sources/gmail/confirm')) return Response.json(notYet, { status: 409 })
    if (path === '/api/sources/gmail/connect') return Response.json({ url: consent })
    if (path === '/api/sources/discovery') {
      if (request.method === 'PUT') discovery = JSON.parse(body).on
      return Response.json({ on: discovery })
    }
    if (request.method === 'GET' && path === '/api/review') return Response.json({ items: [{ id: 'r1', kind: 'sources.new-sender' }] })
    if (request.method === 'GET' && path === '/api/sources/discovered/r1') return Response.json({ id: 'r1', address: 'statements@samplecard.example', area: 'finance', subjects: ['Your Sample Card statement for November-2026 is ready'], canTrack: !limitedReviewer })
    if (request.method === 'POST' && path === '/api/sources/discovered/r1') {
      if (JSON.parse(body).answer === 'track' && limitedReviewer) return Response.json({ error: 'Only a Full Member changes the Tracked senders.' }, { status: 403 })
      return new Response(null, { status: 204 })
    }
    if (path === '/api/sources/gmail/confirm') {
      connections = [{ ...asha, address: pending ?? '' }]
      const address = pending
      pending = null
      return Response.json({ address })
    }
    if (path === '/api/sources/gmail/pending') {
      pending = null
      return new Response(null, { status: 204 })
    }
    if (request.method === 'DELETE') {
      connections = connections.map((c) => ({ ...c, status: 'disconnected' }))
      return new Response(null, { status: 204 })
    }
    if (path.startsWith('/api/secrets/')) {
      clientSet = true
      return new Response(null, { status: 204 })
    }
    if (path === '/api/sources/senders') {
      const { address }: { address: string } = JSON.parse(body)
      senders = [...senders, { id: 's9', address, area: 'finance', addedBy: 'Asha Example', builtIn: address === hdfc.address, subjects: [] }]
      builtIn = builtIn.filter((b) => b.address !== address)
      return Response.json({ id: 's9' }, { status: 201 })
    }
    if (request.method === 'PATCH' && path.startsWith('/api/sources/verdicts/')) {
      const id = path.split('/').pop()
      const { verdict }: { verdict: string } = JSON.parse(body)
      senders = senders.map((s) => ({ ...s, subjects: (s.subjects ?? []).map((t) => (t.id === id ? { ...t, verdict, decidedBy: 'member', needsRule: false } : t)) }))
      return Response.json({ id })
    }
    return Response.json({ error: 'unknown' }, { status: 404 })
  })
  return calls
}

let limitedReviewer = false

afterEach(() => {
  limitedReviewer = false
  cleanup()
  vi.unstubAllGlobals()
})

test('the Google setup guide walks through the client, gives the redirect address, and takes the id and secret (OPS-36, OPS-37)', async () => {
  const calls = server({ clientSet: false })
  render(<Sources personId="p1" full open={() => {}} />)
  await settled()
  const steps = within(screen.getByRole('list', { name: 'Google setup guide' })).getAllByRole('listitem')
  expect(steps.length).toBeGreaterThan(4)
  expect(steps.map((s) => s.textContent).join(' ')).toContain('https://almirah.example.ts.net/api/sources/gmail/callback')
  expect(steps.map((s) => s.textContent).join(' ')).toMatch(/In production/)
  expect(screen.getByText('The Google client is not set up yet.')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'made-up-client.example' } })
  fireEvent.change(screen.getByLabelText('Client secret'), { target: { value: 'made-up-client-secret' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save the Google client' }))
  await settled()
  expect(screen.getByText('The Google client is set up.')).toBeTruthy()
  expect(calls).toContain('PUT /api/secrets/google-client-id {"value":"made-up-client.example"}')
  expect(calls).toContain('PUT /api/secrets/google-client-secret {"value":"made-up-client-secret"}')
})

test("each Member's Gmail is listed with its state in words, and a Member connects their own (CAP-1, APP-23)", async () => {
  server({ connections: [ravi] })
  const opened: string[] = []
  render(<Sources personId="p1" full open={(url) => opened.push(url)} />)
  await settled()
  const items = within(screen.getByRole('list', { name: 'Gmail connections' })).getAllByRole('listitem')
  expect(items.map((i) => i.textContent)).toEqual([expect.stringContaining('Ravi Example: Google no longer accepts this connection')])
  expect(items[0]!.textContent).toContain('In production')
  // Enabled once the server says the Google client is set up.
  screen.getByText('The Google client is set up.')
  fireEvent.click(screen.getByRole('button', { name: 'Connect my Gmail' }))
  await settled()
  expect(opened).toEqual([consent])
})

test('a connected Member can disconnect (CAP-3)', async () => {
  const calls = server()
  render(<Sources personId="p1" full open={() => {}} />)
  await settled()
  expect(screen.getByText('Asha Example: connected as asha@example.test')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Disconnect my Gmail' }))
  await settled()
  expect(screen.getByText('Asha Example: disconnected')).toBeTruthy()
  expect(calls).toContain('DELETE /api/sources/gmail')
})

test('coming back from Google, the outcome is said in words', async () => {
  server()
  render(<Sources personId="p1" full open={() => {}} outcome="failed" />)
  await settled()
  expect(screen.getByRole('alert')).toHaveProperty('textContent', 'Gmail could not be connected. Try again.')
})

test('Tracked senders are listed; a built-in one is tracked when confirmed, and another is added with a backfill depth (CAP-5, CAP-6, CAP-8)', async () => {
  const calls = server({ senders: [{ id: 's1', address: 'made-up-card.example', area: 'finance', addedBy: 'Ravi Example', builtIn: false, subjects: [] }] })
  render(<Sources personId="p1" full open={() => {}} />)
  await settled()
  const list = screen.getByRole('list', { name: 'Tracked senders' })
  expect(within(list).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['made-up-card.example, finance, added by Ravi Example'])
  fireEvent.click(screen.getByRole('button', { name: 'Track HDFC Bank (hdfcbank.net)' }))
  await settled()
  screen.getByText('hdfcbank.net, finance, built in, added by Asha Example')
  expect(calls).toContain('POST /api/sources/senders {"address":"hdfcbank.net","area":"finance"}')

  fireEvent.change(screen.getByLabelText('Sender address or domain'), { target: { value: 'alerts@made-up-bank.example' } })
  fireEvent.change(screen.getByLabelText('Months of mail to fetch'), { target: { value: '6' } })
  fireEvent.click(screen.getByRole('button', { name: 'Track this sender' }))
  await settled()
  screen.getByText('alerts@made-up-bank.example, finance, added by Asha Example')
  expect(calls).toContain('POST /api/sources/senders {"address":"alerts@made-up-bank.example","area":"finance","months":6}')
})

test('Notifications ask a Member to reconnect Gmail when Google refused it, and only them (CAP-4)', async () => {
  const calls = server({ connections: [asha, ravi] })
  render(<GmailNotice personId="p2" />)
  await settled()
  expect(screen.getByRole('link', { name: 'Reconnect Gmail' })).toBeTruthy()
  cleanup()
  render(<GmailNotice personId="p1" />)
  await settled()
  expect(calls.filter((call) => call === 'GET /api/sources/gmail')).toHaveLength(2)
  expect(screen.queryByRole('link', { name: 'Reconnect Gmail' })).toBeNull()
})

test('a Limited Member sees only their own Gmail to connect: the guide, the Google client and the Tracked senders are a Full Member\'s (CAP-33, APP-15)', async () => {
  server({ connections: [] })
  const opened: string[] = []
  render(<Sources personId="p3" full={false} open={(url) => opened.push(url)} />)
  await settled()
  screen.getByText('Your Gmail is not connected.')
  expect(screen.queryByRole('list', { name: 'Google setup guide' })).toBeNull()
  expect(screen.queryByLabelText('Client ID')).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Tracked senders' })).toBeNull()
  expect(screen.queryByRole('button', { name: /^Track/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Connect my Gmail' }))
  await settled()
  expect(opened).toEqual([consent])
})

test('back from Google, the Member is asked to confirm the account that was agreed to, and can discard it (CAP-1)', async () => {
  const calls = server({ connections: [], pending: 'someone-else@example.test' })
  render(<Sources personId="p1" full open={() => {}} outcome="confirm" />)
  await settled()
  expect(screen.getByText('Connect someone-else@example.test to Almirah? Only mail from Tracked senders is read.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Discard this account' }))
  await settled()
  expect(calls).toContain('DELETE /api/sources/gmail/pending')
  expect(screen.queryByText(/Connect someone-else@example.test/)).toBeNull()
})

test('confirming connects the account (CAP-1)', async () => {
  const calls = server({ connections: [], pending: 'asha@example.test' })
  render(<Sources personId="p1" full open={() => {}} outcome="confirm" />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Connect asha@example.test' }))
  await settled()
  expect(screen.getByText('Asha Example: connected as asha@example.test')).toBeTruthy()
  expect(calls).toContain('POST /api/sources/gmail/confirm')
})


test('each Tracked sender lists its subjects in words, flags one that needs a rule, and a Full Member reads or ignores one (CAP-21, CAP-24, APP-23)', async () => {
  const subjects = [
    { id: 'v1', subject: 'debit alert for your account', verdict: 'read', decidedBy: 'model', needsRule: true },
    { id: 'v2', subject: 'an exclusive offer for <name>', verdict: 'ignore', decidedBy: 'keyword', needsRule: false },
    { id: 'v3', subject: 'you have done a upi txn', verdict: 'read', decidedBy: 'rule', needsRule: false },
  ]
  const calls = server({ senders: [{ id: 's1', address: 'hdfcbank.bank.in', area: 'finance', addedBy: 'Asha Example', builtIn: true, subjects, fromOthers: 2 }] })
  render(<Sources personId="p1" full open={() => {}} />)
  await settled()
  const list = screen.getByRole('list', { name: 'Subjects from hdfcbank.bank.in' })
  expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
    expect.stringContaining('debit alert for your account: read by AI. Needs a rule.'),
    expect.stringContaining('an exclusive offer for <name>: ignored.'),
    expect.stringContaining('you have done a upi txn: parsed by rule.'),
  ])
  // A rule reads its alerts whatever the verdict; the verdict still decides that subject's mail no rule reads (review finding 13).
  expect(within(list).getByRole('button', { name: 'Ignore mail no rule reads titled "you have done a upi txn"' })).toBeTruthy()
  // Subjects other Members' inboxes had are a count, with no text (review finding 4).
  expect(screen.getByText('And 2 subjects from other Members\' mail.')).toBeTruthy()
  fireEvent.click(within(list).getByRole('button', { name: 'Read "an exclusive offer for <name>"' }))
  await settled()
  expect(screen.getByText(/an exclusive offer for <name>: read, set by a Member\./)).toBeTruthy()
  expect(calls).toContain('PATCH /api/sources/verdicts/v2 {"verdict":"read"}')
})

test('a Full Member turns discovery of new senders in their Gmail off with a labelled switch (CAP-28, APP-23)', async () => {
  const calls = server()
  render(<Sources personId="p1" full />)
  await settled()
  const toggle = screen.getByRole('switch', { name: 'Suggest new senders from my Gmail' })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle)
  await settled()
  screen.getByRole('switch', { name: 'Suggest new senders from my Gmail', checked: false })
  expect(calls).toContain('PUT /api/sources/discovery {"on":false}')
})

test("a Limited Member is offered no discovery switch: discovery never reads their inbox (CAP-33)", async () => {
  server()
  render(<Sources personId="p1" full={false} />)
  await settled()
  screen.getByRole('button', { name: 'Disconnect my Gmail' })
  expect(screen.queryByRole('switch', { name: 'Suggest new senders from my Gmail' })).toBeNull()
})

test('a suggested sender says who it is and why, and is answered Track, Ignore or Ask later, each a labelled button (CAP-27, APP-23)', async () => {
  for (const [label, answer] of [['Track statements@samplecard.example', 'track'], ['Ignore statements@samplecard.example', 'ignore'], ['Ask later about statements@samplecard.example', 'later']] as const) {
    const calls = server()
    const decided = vi.fn()
    render(<SenderReview item={{ id: 'r1', kind: 'sources.new-sender' }} onDecided={decided} />)
    await settled()
    expect(screen.getByText(/statements@samplecard\.example may send finance mail/)).toBeTruthy()
    expect(screen.getByText('Your Sample Card statement for November-2026 is ready')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: label }))
    await settled()
    expect(decided).toHaveBeenCalled()
    expect(calls).toContain(`POST /api/sources/discovered/r1 {"answer":"${answer}"}`)
    cleanup()
  }
})

test('in Notifications a suggested sender offers only Track, Ignore and Ask later: no Dismiss, which would bring it straight back (review finding 11)', async () => {
  server()
  render(<Review views={{ sources: SenderReview }} />)
  await settled()
  screen.getByRole('button', { name: 'Track statements@samplecard.example' })
  expect(screen.queryByRole('button', { name: /dismiss/i })).toBeNull()
})

test('a suggestion says the address is only what the mail claims, and next to Track both of its effects (review findings 4, 13)', async () => {
  server()
  render(<SenderReview item={{ id: 'r1', kind: 'sources.new-sender' }} onDecided={() => {}} />)
  await settled()
  screen.getByRole('button', { name: 'Track statements@samplecard.example' })
  expect(screen.getByText(/the address the mail claims to be from; it has not been verified/)).toBeTruthy()
  expect(screen.getByText(/goes on the Tracked sender list every Full Member sees/)).toBeTruthy()
  expect(screen.getByText(/mail from it is read in every connected Gmail/)).toBeTruthy()
})

test('a Member who may not Track is offered Ignore and Ask later only (review finding 14)', async () => {
  server()
  limitedReviewer = true
  render(<SenderReview item={{ id: 'r1', kind: 'sources.new-sender' }} onDecided={() => {}} />)
  await settled()
  screen.getByRole('button', { name: 'Ignore statements@samplecard.example' })
  expect(screen.queryByRole('button', { name: 'Track statements@samplecard.example' })).toBeNull()
})

test("the built-in senders found in the Member's own Gmail are listed with a count and the earliest date, until Tracked (APP-28)", async () => {
  const calls = server({ found: [{ ...hdfc, count: 3, earliest: Date.parse('2025-01-15T12:00:00Z') }] })
  render(<Sources personId="p1" full open={() => {}} />)
  await settled()
  const list = screen.getByRole('list', { name: 'Found in your Gmail' })
  expect(within(list).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['HDFC Bank (hdfcbank.net): 3 emails, the earliest from 2025-01-15.'])
  fireEvent.click(screen.getByRole('button', { name: 'Track HDFC Bank (hdfcbank.net)' }))
  await settled()
  screen.getByText('hdfcbank.net, finance, built in, added by Asha Example')
  expect(calls.filter((call) => call === 'GET /api/sources/gmail/found')).toHaveLength(2)
  expect(screen.queryByRole('list', { name: 'Found in your Gmail' })).toBeNull()
})

test.each([
  ['a Full Member is sent to Backups', true],
  ['a Limited Member is told to ask a Full Member', false],
])("refused until backups are set up, Sources says the server's reason: %s (APP-26, #55 review finding 3)", async (_who, full) => {
  server({ connections: [], pending: 'asha@example.test', backupsFirst: true })
  render(<Sources personId="p1" full={full} open={() => {}} outcome="confirm" />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Connect asha@example.test' }))
  await settled()
  expect(screen.getByText(/before backups are set up: a Full Member must choose a backup target in Manage → Backups/)).toBeTruthy()
  if (full) expect(screen.getByRole('link', { name: 'Set up backups' }).getAttribute('href')).toBe('/manage/backups')
  else {
    expect(screen.getByText('Ask a Full Member to set up backups.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Set up backups' })).toBeNull()
  }
  fireEvent.click(screen.getByRole('button', { name: 'Connect my Gmail' }))
  await settled()
  expect(screen.getAllByText(/before backups are set up/)).toHaveLength(1)
})

test('a Full Member sets the Tiingo key here, told what Tiingo learns; a Limited Member is not offered it (HLD-14, APP-15)', async () => {
  server()
  render(<Sources personId="p1" full />)
  await settled()
  expect(screen.getByRole('group', { name: 'Tiingo key' })).toBeTruthy()
  expect(screen.getByText(/so Tiingo learns which US tickers are held, and that year/)).toBeTruthy()
  cleanup()
  server()
  render(<Sources personId="p2" full={false} />)
  await settled()
  expect(screen.queryByRole('group', { name: 'Tiingo key' })).toBeNull()
})

test('when nothing is being imported because backups are not set up, Sources says so and where to fix it (final review, privacy 9)', async () => {
  server({ stopped: 'Nothing is being imported: backups are not set up. A Full Member must add a backup target in Manage → Backups, or choose "later" there.' })
  render(<Sources personId="p1" full open={() => {}} />)
  await settled()
  expect(screen.getByText(/Nothing is being imported: backups are not set up/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Set up backups' }).getAttribute('href')).toBe('/manage/backups')
})
