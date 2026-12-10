import { afterEach, expect, test, vi } from 'vitest'
import { startSignedIn } from '../../test-support.ts'
import { settableSecrets } from './routes.ts'
import { ALMIRAH } from './secrets.ts'

// Built from pieces so the secrets scan does not take it for a real key.
const value = 'made-up-' + 'provider-key-' + 'for-tests'

async function start() {
  const s = await startSignedIn()
  const { app: server, secrets, signedIn } = s
  // Every request in this file is made by the signed-in first Member, unless it says otherwise.
  const app = { routes: server.routes, request: (path: string, init?: RequestInit) => server.request(path, signedIn(init)), server: { request: server.request, join: s.join } }
  return { app, secrets }
}
const put = (body: string) => ({ method: 'PUT', headers: { 'content-type': 'application/json' }, body })

// What a set-up server holds before anyone sets anything: its own two secrets.
const serverOwn = ['auth-secret', 'server-private-key']

afterEach(() => vi.restoreAllMocks())

test('PUT /api/secrets/:name saves the secret for the server to use (OPS-10)', async () => {
  const { app, secrets } = await start()

  const res = await app.request('/api/secrets/anthropic-api-key', put(JSON.stringify({ value })))

  expect(res.status).toBe(204)
  expect(await secrets.get('anthropic-api-key', ALMIRAH)).toBe(value)
})

test('GET /api/secrets says which secrets are set, and nothing more (OPS-11)', async () => {
  const { app } = await start()
  await app.request('/api/secrets/anthropic-api-key', put(JSON.stringify({ value })))

  const res = await app.request('/api/secrets')

  expect(await res.json()).toEqual({ set: ['anthropic-api-key'] })
})

test('a name Manage does not offer is refused', async () => {
  const { app, secrets } = await start()

  const res = await app.request('/api/secrets/web-push-private-key', put(JSON.stringify({ value })))

  expect(res.status).toBe(404)
  expect(await secrets.names(ALMIRAH)).toEqual(serverOwn)
})

test.each([['an empty value', JSON.stringify({ value: '' })], ['no value', '{}'], ['a body that is not JSON', value]])(
  '%s is refused',
  async (_what, body) => {
    const { app, secrets } = await start()

    const res = await app.request('/api/secrets/anthropic-api-key', put(body))

    expect(res.status).toBe(400)
    expect(await secrets.names(ALMIRAH)).toEqual(serverOwn)
  },
)

test('no endpoint returns a secret (OPS-11, acceptance 4)', async () => {
  const { app } = await start()
  const bodies: string[] = []
  for (const name of settableSecrets) {
    // A Google client id is public by design: it is in every consent-screen address (CAP-1). Only its secret is secret.
    const res = await app.request(`/api/secrets/${name}`, put(JSON.stringify({ value: name === 'google-client-id' ? 'made-up-client.example' : value })))
    bodies.push(await res.text())
  }
  // The backup password and a target's rclone configuration are secrets too (OPS-10, OPS-16).
  const post = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect((await app.request('/api/backups/password', post({ password: value, saved: true }))).status).toBe(204)
  expect((await app.request('/api/backups/targets', post({ name: 'Made-up drive', folder: 'almirah', config: `type = drive\ntoken = ${value}` }))).status).toBe(201)

  // Every route the app has, so an endpoint added later is scanned too.
  for (const route of app.routes) {
    if (route.path === '/api/auth/*') continue // each of better-auth's endpoints gets a real request in auth-endpoints.test.ts
    const path = route.path.replace(/:\w+/g, settableSecrets[0]!).replace('*', '')
    const method = route.method === 'ALL' ? 'GET' : route.method
    const res = await app.request(path, method === 'GET' ? {} : { ...put(JSON.stringify({ value })), method })
    bodies.push(await res.text(), JSON.stringify([...res.headers]))
  }

  expect(bodies.length).toBeGreaterThan(settableSecrets.length + 3)
  expect(bodies.join('\n')).not.toContain(value)
})

test('setting a secret, or failing to, logs none of it (OPS-12)', async () => {
  const { app } = await start()
  const logged: string[] = []
  const record = (...args: unknown[]) => (logged.push(args.map(String).join(' ')), true)
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, method).mockImplementation(record)
  vi.spyOn(process.stdout, 'write').mockImplementation(record)
  vi.spyOn(process.stderr, 'write').mockImplementation(record)

  await app.request('/api/secrets/anthropic-api-key', put(JSON.stringify({ value })))
  await app.request('/api/secrets/anthropic-api-key', put(value))
  await app.request('/api/secrets/' + value, put(JSON.stringify({ value })))

  expect(logged.join('\n')).not.toContain(value)
})

test('GET and PUT /api/secrets answer 401 with no session, and save nothing (HH-29)', async () => {
  const { app, secrets } = await start()

  expect((await app.server.request('/api/secrets')).status).toBe(401)
  expect((await app.server.request('/api/secrets/anthropic-api-key', put(JSON.stringify({ value })))).status).toBe(401)
  expect(await secrets.names(ALMIRAH)).toEqual(serverOwn)
})
test('the server\'s own secrets cannot be listed or set through /api/secrets (OPS-11)', async () => {
  const { app, secrets } = await start()
  const before = { auth: await secrets.get('auth-secret', ALMIRAH), key: await secrets.get('server-private-key', ALMIRAH) }
  expect(before.auth && before.key).toBeTruthy()

  expect(await (await app.request('/api/secrets')).json()).toEqual({ set: [] })
  for (const name of ['auth-secret', 'server-private-key']) {
    expect((await app.request(`/api/secrets/${name}`, put(JSON.stringify({ value })))).status).toBe(404)
  }
  expect({ auth: await secrets.get('auth-secret', ALMIRAH), key: await secrets.get('server-private-key', ALMIRAH) }).toEqual(before)
})

test('GET and PUT /api/secrets answer 403 to a Limited Member, and save nothing (HH-29, HH-30)', async () => {
  const { app, secrets } = await start()
  const asKavi = await app.server.join('Kavi Example', 'kavi@example.test', 'limited')

  expect((await app.server.request('/api/secrets', asKavi())).status).toBe(403)
  expect((await app.server.request('/api/secrets/anthropic-api-key', asKavi(put(JSON.stringify({ value }))))).status).toBe(403)
  expect(await secrets.names(ALMIRAH)).toEqual(serverOwn)
})
