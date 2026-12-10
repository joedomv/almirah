// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { fakeFetch, settled } from '../../test-support'
import { ProviderKeys } from './ProviderKeys'

// Built from pieces so the secrets scan does not take it for a real key.
const value = 'made-up-' + 'provider-key-' + 'for-tests'

interface Call {
  method: string
  path: string
  body: string | undefined
}

/** A made-up server: it remembers which secrets are set, and never has a value to give back. */
function server({ set = [] as string[], failPut = false } = {}) {
  const calls: Call[] = []
  fakeFetch(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://almirah.test'), init)
    const path = new URL(request.url).pathname
    calls.push({ method: request.method, path, body: request.method === 'GET' ? undefined : await request.text() })
    if (request.method === 'GET') return Response.json({ set })
    if (failPut) return Response.json({ error: 'made-up failure' }, { status: 500 })
    set = [...set, path.split('/').pop()!]
    return new Response(null, { status: 204 })
  })
  return calls
}

const row = (name: string) => within(screen.getByRole('group', { name }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('each provider key says in words whether it is set (OPS-11, APP-23)', async () => {
  server({ set: ['anthropic-api-key'] })
  render(<ProviderKeys />)

  await settled()
  expect(row('Anthropic key').getByText('Set')).toBeTruthy()
  expect(row('OpenAI key').getByText('Not set')).toBeTruthy()
})

test('a key that is set is never shown: the box starts empty', async () => {
  server({ set: ['anthropic-api-key'] })
  render(<ProviderKeys />)
  await settled()
  row('Anthropic key').getByText('Set')

  expect((screen.getByLabelText('New Anthropic key') as HTMLInputElement).value).toBe('')
})

test('saving a key sends it, empties the box and shows it as set (OPS-11)', async () => {
  const calls = server()
  render(<ProviderKeys />)
  await settled()
  row('OpenAI key').getByText('Not set')

  fireEvent.change(screen.getByLabelText('New OpenAI key'), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Save OpenAI key' }))

  await settled()
  expect(row('OpenAI key').getByText('Set')).toBeTruthy()
  expect(calls).toContainEqual({ method: 'PUT', path: '/api/secrets/openai-api-key', body: JSON.stringify({ value }) })
  expect((screen.getByLabelText('New OpenAI key') as HTMLInputElement).value).toBe('')
  expect(document.body.innerHTML).not.toContain(value)
})

test('a save that fails says so and keeps what was typed', async () => {
  server({ failPut: true })
  render(<ProviderKeys />)
  await settled()
  row('OpenAI key').getByText('Not set')

  fireEvent.change(screen.getByLabelText('New OpenAI key'), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Save OpenAI key' }))

  await settled()
  expect(screen.getByRole('alert').textContent).toMatch(/could not save/i)
  expect(row('OpenAI key').getByText('Not set')).toBeTruthy()
  expect((screen.getByLabelText('New OpenAI key') as HTMLInputElement).value).toBe(value)
})

test('the key is typed into a password box, and every control has a label (APP-23)', async () => {
  server()
  render(<ProviderKeys />)
  await settled()
  row('OpenAI key').getByText('Not set')

  expect((screen.getByLabelText('New Anthropic key') as HTMLInputElement).type).toBe('password')
  for (const control of document.querySelectorAll('input, button, [role=button]')) {
    expect(control.getAttribute('aria-label'), control.outerHTML).toBeTruthy()
  }
})
