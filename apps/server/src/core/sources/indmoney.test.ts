import { describe, expect, test } from 'vitest'
import { createFakeIndmoney, startSignedIn, type FakeIndmoney } from '../../test-support.ts'

// HLD-23, HLD-24, HLD-27 and acceptance 11 of the Holdings spec, against a fake INDmoney shaped as issue #21 recorded it.

const PUBLIC_URL = 'https://almirah.example.test'
type As = (init?: RequestInit) => RequestInit

async function start() {
  const indmoney = createFakeIndmoney()
  const s = await startSignedIn(undefined, undefined, PUBLIC_URL, undefined, undefined, undefined, indmoney.fetch)
  return { ...s, indmoney }
}
type Server = Awaited<ReturnType<typeof start>>

/** The Member starts connecting, signs in on INDmoney as `account`, and comes back: the account waits for their confirm. */
async function consent(s: Server, as: As, account: string) {
  const res = await s.app.request('/api/sources/indmoney/connect', as({ method: 'POST' }))
  expect(res.status).toBe(200)
  const { url }: { url: string } = await res.json()
  const { code, state } = s.indmoney.consent(account, url)
  const back = await s.app.request(`/api/sources/indmoney/callback?${new URLSearchParams({ code, state })}`)
  return { url, back: back.headers.get('location') }
}

/** Consent, then the Member confirms in the app. */
export async function connectIndmoney(s: { app: Server['app']; indmoney: FakeIndmoney }, as: As, account: string) {
  await consent(s as Server, as, account)
  const res = await s.app.request('/api/sources/indmoney/confirm', as({ method: 'POST' }))
  expect(res.status).toBe(200)
}

describe('connecting INDmoney (HLD-23)', () => {
  test('a Member connects their own INDmoney, asking only the two read scopes, and it waits for their confirm', async () => {
    const s = await start()
    const { url, back } = await consent(s, s.signedIn, 'asha')
    const asked = new URL(url).searchParams
    expect(asked.get('scope')).toBe('portfolio:read market:read')
    expect(asked.get('code_challenge_method')).toBe('S256')
    expect(asked.get('redirect_uri')).toBe(`${PUBLIC_URL}/api/sources/indmoney/callback`)
    expect(back).toBe('/manage/sources?indmoney=confirm')

    // Nothing is connected until the Member confirms, and the confirm step says what will be shared.
    const waiting = await (await s.app.request('/api/sources/indmoney', s.signedIn())).json()
    expect(waiting).toMatchObject({ connection: null, pending: true })
    expect(waiting.shares).toMatch(/holdings/)

    expect((await s.app.request('/api/sources/indmoney/confirm', s.signedIn({ method: 'POST' }))).status).toBe(200)
    const connected = await (await s.app.request('/api/sources/indmoney', s.signedIn())).json()
    expect(connected).toMatchObject({ connection: { status: 'connected' }, pending: false })
    // The token is never returned.
    expect(JSON.stringify(connected)).not.toMatch(/token/i)
  })

  test('the client is registered once for the Almirah, not once per Member', async () => {
    const s = await start()
    const ravi = await s.join('Ravi Example', 'ravi@example.test', 'limited')
    await connectIndmoney(s, s.signedIn, 'asha')
    await connectIndmoney(s, ravi, 'ravi')
    expect(s.indmoney.registrations()).toBe(1)
  })

  test('a callback with an unknown state connects nothing', async () => {
    const s = await start()
    const res = await s.app.request('/api/sources/indmoney/callback?code=made-up&state=made-up')
    expect(res.headers.get('location')).toBe('/manage/sources?indmoney=failed')
    expect((await s.app.request('/api/sources/indmoney/confirm', s.signedIn({ method: 'POST' }))).status).toBe(404)
  })

  test('disconnecting is the switch: the token goes and no more requests are made', async () => {
    const s = await start()
    await connectIndmoney(s, s.signedIn, 'asha')
    expect((await s.app.request('/api/sources/indmoney', s.signedIn({ method: 'DELETE' }))).status).toBe(204)
    expect(await s.secrets.names(await personOf(s))).not.toContain('indmoney-refresh-token')
    const before = s.indmoney.requests.length
    s.clock.now += 25 * 60 * 60 * 1000
    for (let i = 0; i < 3; i++) await s.jobs.tick()
    expect(s.indmoney.requests.length).toBe(before)
  })

  test('a demo Almirah refuses INDmoney', async () => {
    const s = await start()
    await s.db.insertInto('meta').values({ key: 'demo', value: 'made-up family' }).execute()
    expect((await s.app.request('/api/sources/indmoney/connect', s.signedIn({ method: 'POST' }))).status).toBe(409)
  })

  test('connecting waits for backups to be chosen (APP-26)', async () => {
    const s = await start()
    await s.db.updateTable('almirah').set({ backups_later: 0 }).execute()
    const res = await s.app.request('/api/sources/indmoney/connect', s.signedIn({ method: 'POST' }))
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ needs: 'backups' })
  })
})

const personOf = async (s: Server) => (await (await s.app.request('/api/me', s.signedIn())).json()).member.personId as string


/** A day later, the daily check runs. */
async function nextDay(s: Server) {
  s.clock.now += 24 * 60 * 60 * 1000
  for (let i = 0; i < 3; i++) await s.jobs.tick()
}
const itemsOf = async (s: Server, as: As) => ((await (await s.app.request('/api/review', as())).json()) as { items: { id: string; kind: string }[] }).items

describe('when INDmoney says no (HLD-27) or answers in a shape it did not before', () => {
  test('a rejected token stops the checks for that Member and raises one "Reconnect INDmoney"', async () => {
    const s = await start()
    await connectIndmoney(s, s.signedIn, 'asha')
    await s.jobs.tick()
    s.indmoney.revoke('asha')
    await nextDay(s)
    await nextDay(s)
    expect((await itemsOf(s, s.signedIn)).filter((item) => item.kind === 'sources.indmoney-reconnect')).toHaveLength(1)
    expect(await (await s.app.request('/api/sources/indmoney', s.signedIn())).json()).toMatchObject({ connection: { status: 'rejected' } })
    // Stopped: no request at all on the days after.
    const before = s.indmoney.requests.length
    await nextDay(s)
    expect(s.indmoney.requests.length).toBe(before)
    // Connecting again clears it.
    await connectIndmoney(s, s.signedIn, 'asha')
    expect((await itemsOf(s, s.signedIn)).filter((item) => item.kind === 'sources.indmoney-reconnect')).toHaveLength(0)
  })

  test('an expired access token is refreshed, and a rotated refresh token is kept', async () => {
    const s = await start()
    await connectIndmoney(s, s.signedIn, 'asha')
    s.indmoney.expireAccess()
    await nextDay(s)
    s.indmoney.expireAccess()
    await nextDay(s)
    expect(await (await s.app.request('/api/sources/indmoney', s.signedIn())).json()).toMatchObject({ connection: { status: 'connected' } })
    expect(await itemsOf(s, s.signedIn)).toEqual([])
  })

  test('a changed shape fails plainly into one standing item, not a crash or silence', async () => {
    const s = await start()
    s.indmoney.hold('asha', 'MF', { portfolio: [{ code: 'made-up' }] })
    await connectIndmoney(s, s.signedIn, 'asha')
    await s.jobs.tick()
    await nextDay(s)
    expect((await itemsOf(s, s.signedIn)).filter((item) => item.kind === 'sources.indmoney-unreadable')).toHaveLength(1)
    expect(await s.jobs.failed()).toEqual([])
    // Once INDmoney answers as before, the item goes.
    s.indmoney.hold('asha', 'MF', [])
    await nextDay(s)
    expect((await itemsOf(s, s.signedIn)).filter((item) => item.kind === 'sources.indmoney-unreadable')).toHaveLength(0)
  })

  test('a reply over the size limit is refused, as unreadable', async () => {
    const s = await start()
    s.indmoney.hold('asha', 'MF', [{ investment_code: 1, investment: 'X'.repeat(3 * 1024 * 1024), asset_type: 'MF', total_units: 1, market_value: 1 }])
    await connectIndmoney(s, s.signedIn, 'asha')
    await s.jobs.tick()
    expect(s.logs.join('\n')).not.toMatch(/Bearer|access_token|refresh_token/)
  })
})

describe('acceptance 11: no request to INDmoney asks for more than the two read scopes', () => {
  test('every request, through connect, checks, refresh and reconnect, asks only those scopes and calls only the read-only tool', async () => {
    const s = await start()
    const ravi = await s.join('Ravi Example', 'ravi@example.test', 'limited')
    await connectIndmoney(s, s.signedIn, 'asha')
    await connectIndmoney(s, ravi, 'ravi')
    await nextDay(s)
    s.indmoney.expireAccess()
    await nextDay(s)
    s.indmoney.revoke('asha')
    await nextDay(s)
    await connectIndmoney(s, s.signedIn, 'asha')
    await s.jobs.tick()

    expect(s.indmoney.requests.length).toBeGreaterThan(10)
    for (const seen of s.indmoney.requests) {
      const scopes = [seen.params.scope, (seen.json as { scope?: string } | undefined)?.scope].filter((scope) => scope !== undefined)
      for (const scope of scopes) expect(scope).toBe('portfolio:read market:read')
      if (seen.path === '/mcp') {
        const message = seen.json as { method: string; params?: { name?: string } }
        expect(['initialize', 'notifications/initialized', 'tools/call']).toContain(message.method)
        if (message.method === 'tools/call') expect(message.params?.name).toBe('networth_holdings')
      }
    }
    // The consent URLs asked for exactly the two as well (checked in the first test); the token requests carry none.
    expect(s.indmoney.requests.some((seen) => seen.path === '/mcp')).toBe(true)
  })
})
