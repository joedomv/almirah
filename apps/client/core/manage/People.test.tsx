// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { People } from './People'

type Person = { id: string; name: string; email: string | null; role: string | null; dateOfBirth: string | null; relationship: string | null; left: boolean; guardians: string[] }
const person = { dateOfBirth: null, relationship: null, left: false, guardians: [] as string[] }
const asha = { ...person, id: 'p1', name: 'Asha Example', email: 'asha@example.test', role: 'full' }
const ravi = { ...person, id: 'p2', name: 'Ravi Example', email: 'ravi@example.test', role: 'full' }
const kavi = { ...person, id: 'p3', name: 'Kavi Example', email: 'kavi@example.test', role: 'limited' }
const mira = { ...person, id: 'p4', name: 'Mira Example', email: null, role: null, relationship: 'daughter', dateOfBirth: '2015-06-01', guardians: ['p1'] }
const link = 'https://almirah.example.ts.net/invite?token=0123abcd&key=TWFkZS11cA'

/** A made-up server holding People and open invites. */
function server({ people = [asha] as Person[], invites = [] as { id: string; expiresAt: string }[], fail = false } = {}) {
  const calls: string[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const path = new URL(request.url).pathname
    calls.push(`${request.method} ${path}${['POST', 'PUT', 'PATCH'].includes(request.method) ? ' ' + (await request.text()) : ''}`)
    // Like the real server: a JSON body that does not say it is JSON is not read.
    if (['POST', 'PUT', 'PATCH'].includes(request.method) && request.headers.get('content-type') !== 'application/json') return Response.json({ error: 'not JSON' }, { status: 400 })
    if (fail && request.method !== 'GET') return Response.json({ error: 'made-up failure' }, { status: 500 })
    if (request.method === 'GET') return Response.json(path === '/api/people' ? { people } : { invites })
    if (request.method === 'DELETE') {
      invites = invites.filter((invite) => !path.endsWith(invite.id))
      return new Response(null, { status: 204 })
    }
    if (path !== '/api/invites') return Response.json({ ok: true }, { status: request.method === 'POST' ? 201 : 200 })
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
  render(<People me="p1" />)
  await settled()
  const members = within(screen.getByRole('list', { name: 'Members' })).getAllByRole('listitem')
  expect(members.map((m) => m.textContent)).toEqual(['Asha Example, asha@example.test, Full Member', 'Ravi Example, ravi@example.test, Full Member'])
  expect(within(screen.getByRole('list', { name: 'Open invites' })).getAllByRole('listitem')).toHaveLength(1)
})

test('with no open invite, the screen says so in words (APP-23)', async () => {
  server()
  render(<People me="p1" />)
  await settled()
  expect(screen.getByText('No open invites.')).toBeTruthy()
})

test('a Member creates an invite and sees its QR code and link, both labelled (HH-14, APP-23)', async () => {
  const calls = server()
  render(<People me="p1" />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Invite a Member' }))
  await settled()
  expect(screen.getByRole('img', { name: /^Invite QR code/ })).toBeTruthy()
  expect(screen.getByLabelText('Invite link').textContent).toBe(link)
  expect(screen.getByText(/works once/)).toBeTruthy()
  // The invite carries the address this device reaches the server on.
  expect(calls).toContain(`POST /api/invites ${JSON.stringify({ server: window.location.origin, role: 'full', guardians: [], personId: null })}`)
  expect(within(screen.getByRole('list', { name: 'Open invites' })).getAllByRole('listitem')).toHaveLength(1)
})

test('a Member cancels an open invite (HH-16)', async () => {
  const calls = server({ invites: [{ id: 'i1', expiresAt: '2026-01-02T00:00:00.000Z' }] })
  render(<People me="p1" />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: /^Cancel the invite that expires/ }))
  await settled()
  expect(screen.getByText('No open invites.')).toBeTruthy()
  expect(calls).toContain('DELETE /api/invites/i1')
})

test('when an invite cannot be made, the Member is told in words (APP-23)', async () => {
  server({ fail: true })
  render(<People me="p1" />)
  await settled()
  fireEvent.click(screen.getByRole('button', { name: 'Invite a Member' }))
  await settled()
  expect(screen.getByRole('alert').textContent).toContain('Not done')
})

test('every control on the screen has a screen-reader label (APP-23)', async () => {
  server({ invites: [{ id: 'i1', expiresAt: '2026-01-02T00:00:00.000Z' }] })
  const { container } = render(<People me="p1" />)
  await settled()
  screen.getByRole('button', { name: /^Cancel/ })
  const controls = [...container.querySelectorAll('input, [role="button"], button, img, [role="img"]')]
  expect(controls.length).toBeGreaterThan(1)
  for (const control of controls) expect(control.getAttribute('aria-label')).toBeTruthy()
})

const press = async (name: string) => {
  await settled()
  fireEvent.click(screen.getByRole('button', { name }))
}
const flip = async (name: string) => {
  await settled()
  fireEvent.click(screen.getByRole('switch', { name }))
}

test('a Full Member invites a Limited Member and names a Guardian (HH-14)', async () => {
  const calls = server({ people: [asha, ravi] })
  render(<People me="p1" />)
  await settled()
  fireEvent.click(screen.getByRole('radio', { name: 'Limited Member' }))
  await flip('Ravi Example is a Guardian of the person joining')
  await press('Invite a Member')
  await settled()
  screen.getByLabelText('Invite link')
  expect(calls).toContain(`POST /api/invites ${JSON.stringify({ server: window.location.origin, role: 'limited', guardians: ['p2'], personId: null })}`)
})

test('an invite can be for a Dependent, who keeps their records (HH-20)', async () => {
  const calls = server({ people: [asha, mira] })
  render(<People me="p1" />)
  await settled()
  fireEvent.click(screen.getByRole('radio', { name: 'Mira Example, who keeps their records' }))
  await press('Invite a Member')
  await settled()
  screen.getByLabelText('Invite link')
  expect(calls).toContain(`POST /api/invites ${JSON.stringify({ server: window.location.origin, role: 'full', guardians: [], personId: 'p4' })}`)
})

test('Dependents are listed with their Guardians, in words (HH-17, HH-19)', async () => {
  server({ people: [asha, mira] })
  render(<People me="p1" />)
  await settled()
  const dependents = within(screen.getByRole('list', { name: 'Dependents' })).getAllByRole('listitem')
  expect(dependents[0]!.textContent).toContain('Mira Example, daughter, born 2015-06-01. Guardians: Asha Example.')
})

test('a Full Member adds a Dependent, with themselves as Guardian unless they choose otherwise (HH-18)', async () => {
  const calls = server({ people: [asha, ravi] })
  render(<People me="p1" />)
  await settled()
  fireEvent.change(screen.getByLabelText("Dependent's name"), { target: { value: 'Mira Example' } })
  fireEvent.change(screen.getByLabelText('Relationship, such as daughter'), { target: { value: 'daughter' } })
  await flip('Ravi Example is a Guardian of the new Dependent')
  await press('Add the Dependent')
  await settled()
  expect(calls).toContain(`POST /api/people ${JSON.stringify({ name: 'Mira Example', dateOfBirth: null, relationship: 'daughter', guardians: ['p1', 'p2'] })}`)
})

test("a Full Member changes a Dependent's Guardians, and raises a Limited Member to Full (HH-19, HH-31)", async () => {
  const calls = server({ people: [asha, ravi, kavi, mira] })
  render(<People me="p1" />)
  await flip('Ravi Example is a Guardian of Mira Example')
  await settled()
  expect(calls).toContain(`PUT /api/people/p4/guardians ${JSON.stringify({ guardians: ['p1', 'p2'] })}`)
  await press('Make Kavi Example a Full Member')
  await settled()
  expect(calls).toContain(`PATCH /api/members/p3/role ${JSON.stringify({ role: 'full' })}`)
})

test("a refused change says the server's reason in words (APP-23)", async () => {
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') return Response.json(String(input).includes('people') ? { people: [asha] } : { invites: [] })
    return Response.json({ error: 'There must always be a Full Member, and you are the last one.' }, { status: 409 })
  })
  render(<People me="p1" />)
  await press('Make me a Limited Member')
  await settled()
  expect(screen.getByRole('alert').textContent).toContain('you are the last one')
})

test('lowering your own role hands back to the app, which knows you are Limited now, instead of reloading what you can no longer see (HH-31, APP-15)', async () => {
  const calls = server({ people: [asha, ravi] })
  const onLowered = vi.fn()
  render(<People me="p1" onLowered={onLowered} />)
  await press('Make me a Limited Member')
  await settled()
  expect(onLowered).toHaveBeenCalled()
  const after = calls.slice(calls.indexOf(`PATCH /api/members/p1/role ${JSON.stringify({ role: 'limited' })}`) + 1)
  expect(after.filter((call) => call.startsWith('GET'))).toEqual([])
})

test('while a Guardian change is being saved, every Guardian switch is disabled, so two quick changes cannot undo each other', async () => {
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => Response.json((init?.method ?? 'GET') !== 'GET' ? { ok: true } : String(input).includes('people') ? { people: [asha, ravi, mira] } : { invites: [] }))
  // A change reaches the made-up server only when released, so settled() does not wait for it.
  let release = () => {}
  const answer = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') !== 'GET') await new Promise<void>((resolve) => (release = resolve))
    return answer(input, init)
  })
  render(<People me="p1" />)
  await flip('Ravi Example is a Guardian of Mira Example')
  expect(screen.getByRole('switch', { name: 'Asha Example is a Guardian of Mira Example' }).getAttribute('aria-disabled')).toBe('true')
  release()
  await settled()
  expect(screen.getByRole('switch', { name: 'Asha Example is a Guardian of Mira Example' }).getAttribute('aria-disabled')).not.toBe('true')
})

test('the People screen scrolls, so nothing is out of reach with many People or large text (APP-23)', async () => {
  server({ people: [asha] })
  render(<People me="p1" />)
  await settled()
  const heading = screen.getByRole('heading', { name: 'People' })
  let node: HTMLElement | null = heading
  while (node && !['auto', 'scroll'].includes(getComputedStyle(node).overflowY)) node = node.parentElement
  expect(node, 'a scrolling container around the screen').not.toBeNull()
})
