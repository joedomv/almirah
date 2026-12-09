// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { People } from './People'

const asha = { id: 'p1', name: 'Asha Example', email: 'asha@example.test', role: 'full' }
const ravi = { id: 'p2', name: 'Ravi Example', email: 'ravi@example.test', role: 'full' }
const link = 'https://almirah.example.ts.net/invite?token=0123abcd&key=TWFkZS11cA'

/** A made-up server holding People and open invites. */
function server({ people = [asha], invites = [] as { id: string; expiresAt: string }[], fail = false } = {}) {
  const calls: string[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const path = new URL(request.url).pathname
    calls.push(`${request.method} ${path}${request.method === 'POST' ? ' ' + (await request.text()) : ''}`)
    // Like the real server: a JSON body that does not say it is JSON is not read.
    if (request.method === 'POST' && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
    if (fail && request.method !== 'GET') return Response.json({ error: 'made-up failure' }, { status: 500 })
    if (request.method === 'GET') return Response.json(path === '/api/people' ? { people } : { invites })
    if (request.method === 'DELETE') {
      invites = invites.filter((invite) => !path.endsWith(invite.id))
      return new Response(null, { status: 204 })
    }
    const invite = { id: 'i9', expiresAt: '2026-01-02T00:00:00.000Z' }
    invites = [...invites, invite]
    return Response.json({ ...invite, link, qr: 'data:image/png;base64,TWFkZS11cA==' }, { status: 201 })
  })
  return calls
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('Manage → People lists the Members and the open invites', async () => {
  server({ people: [asha, ravi], invites: [{ id: 'i1', expiresAt: '2026-01-02T00:00:00.000Z' }] })
  render(<People />)
  const members = within(await screen.findByRole('list', { name: 'Members' })).getAllByRole('listitem')
  expect(members.map((m) => m.textContent)).toEqual(['Asha Example, asha@example.test, Full Member', 'Ravi Example, ravi@example.test, Full Member'])
  expect(within(screen.getByRole('list', { name: 'Open invites' })).getAllByRole('listitem')).toHaveLength(1)
})

test('with no open invite, the screen says so in words (APP-23)', async () => {
  server()
  render(<People />)
  expect(await screen.findByText('No open invites.')).toBeTruthy()
})

test('a Member creates an invite and sees its QR code and link, both labelled (HH-14, APP-23)', async () => {
  const calls = server()
  render(<People />)
  fireEvent.click(await screen.findByRole('button', { name: 'Invite a Member' }))
  expect((await screen.findByRole('img', { name: /^Invite QR code/ }))).toBeTruthy()
  expect(screen.getByLabelText('Invite link').textContent).toBe(link)
  expect(screen.getByText(/works once/)).toBeTruthy()
  // The invite carries the address this device reaches the server on.
  expect(calls).toContain(`POST /api/invites ${JSON.stringify({ server: window.location.origin })}`)
  expect(within(screen.getByRole('list', { name: 'Open invites' })).getAllByRole('listitem')).toHaveLength(1)
})

test('a Member cancels an open invite (HH-16)', async () => {
  const calls = server({ invites: [{ id: 'i1', expiresAt: '2026-01-02T00:00:00.000Z' }] })
  render(<People />)
  fireEvent.click(await screen.findByRole('button', { name: /^Cancel the invite that expires/ }))
  expect(await screen.findByText('No open invites.')).toBeTruthy()
  expect(calls).toContain('DELETE /api/invites/i1')
})

test('when an invite cannot be made, the Member is told in words (APP-23)', async () => {
  server({ fail: true })
  render(<People />)
  fireEvent.click(await screen.findByRole('button', { name: 'Invite a Member' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Not done')
})

test('every control on the screen has a screen-reader label (APP-23)', async () => {
  server({ invites: [{ id: 'i1', expiresAt: '2026-01-02T00:00:00.000Z' }] })
  const { container } = render(<People />)
  await screen.findByRole('button', { name: /^Cancel/ })
  const controls = [...container.querySelectorAll('input, [role="button"], button, img, [role="img"]')]
  expect(controls.length).toBeGreaterThan(1)
  for (const control of controls) expect(control.getAttribute('aria-label')).toBeTruthy()
})
