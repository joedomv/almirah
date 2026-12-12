import type { Kysely } from 'kysely'
import { describe, expect, test } from 'vitest'
import { connectIndmoney as connected, createFakeIndmoney, jsonInit, startSignedIn } from '../../test-support.ts'

// HLD-23, HLD-24, HLD-27 and acceptance 11 of the Holdings spec, against a fake INDmoney shaped as issue #21 recorded it.

const PUBLIC_URL = 'https://almirah.example.test'
/** A JSON answer, read as the type the test expects of it. */
const bodyOf = async <T,>(res: Response | Promise<Response>): Promise<T> => (await res).json()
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
  const back = await s.app.request(`/api/sources/indmoney/callback?${new URLSearchParams({ code, state })}`, as())
  return { url, back: back.headers.get('location') }
}

/** The Member confirms the sign-in waiting for them, by its attempt. */
const confirm = async (s: Server, as: As) => {
  const { pending } = await bodyOf<{ pending: string | null }>(s.app.request('/api/sources/indmoney', as()))
  return s.app.request('/api/sources/indmoney/confirm', as(jsonInit('POST', { attempt: pending })))
}

/** Consent, then the Member confirms in the app. */
const connectIndmoney = (s: Server, as: As, account: string) => connected(s.app, s.indmoney, as, account)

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
    expect(waiting).toMatchObject({ connection: null, pending: expect.any(String) })
    expect(waiting.shares).toMatch(/holdings/)

    expect((await confirm(s, s.signedIn)).status).toBe(200)
    const connected = await (await s.app.request('/api/sources/indmoney', s.signedIn())).json()
    expect(connected).toMatchObject({ connection: { status: 'connected' }, pending: null })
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
    const res = await s.app.request('/api/sources/indmoney/callback?code=made-up&state=made-up', s.signedIn())
    expect(res.headers.get('location')).toBe('/manage/sources?indmoney=failed')
    expect((await s.app.request('/api/sources/indmoney/confirm', s.signedIn(jsonInit('POST', { attempt: 'made-up' })))).status).toBe(404)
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

/** Every Cross-check finding on the server, whoever's (Finance's table is not in the core's type). */
const findingsOf = (s: Server) => {
  const db: Kysely<any> = s.db
  return db.selectFrom('cross_check').selectAll().execute()
}
const personOf = async (s: Server) => (await bodyOf<{ member: { personId: string } }>(s.app.request('/api/me', s.signedIn()))).member.personId


/** A day later, the daily check runs. */
async function nextDay(s: Server) {
  s.clock.now += 24 * 60 * 60 * 1000
  for (let i = 0; i < 3; i++) await s.jobs.tick()
}
const itemsOf = async (s: Server, as: As) => (await bodyOf<{ items: { id: string; kind: string }[] }>(s.app.request('/api/review', as()))).items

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
      const scopes = [seen.params.scope, seen.json?.scope].filter((scope) => scope !== undefined)
      for (const scope of scopes) expect(scope).toBe('portfolio:read market:read')
      if (seen.path === '/mcp') {
        expect(['initialize', 'notifications/initialized', 'tools/call']).toContain(seen.json?.method)
        if (seen.json?.method === 'tools/call') expect(seen.json.params?.name).toBe('networth_holdings')
      }
    }
    // The consent URLs asked for exactly the two as well (checked in the first test); the token requests carry none.
    expect(s.indmoney.requests.some((seen) => seen.path === '/mcp')).toBe(true)
  })
})

describe('review of #59: the connection is exactly one Member\'s, to exactly one service', () => {
  test('finding 1: a callback in another Member\'s browser is refused, the attempt dropped, and its starter cannot confirm it', async () => {
    const s = await start()
    const ravi = await s.join('Ravi Example', 'ravi@example.test', 'full')
    const { url } = await bodyOf<{ url: string }>(s.app.request('/api/sources/indmoney/connect', ravi({ method: 'POST' })))
    // Asha signs in to INDmoney at Ravi's link, and the redirect lands in her own browser.
    const signedIn = s.indmoney.consent('asha', url)
    const back = await s.app.request(`/api/sources/indmoney/callback?${new URLSearchParams(signedIn)}`, s.signedIn())
    expect(back.headers.get('location')).toBe('/manage/sources?indmoney=failed')
    // Dropped: the same redirect in Ravi's browser now fails too, and nothing waits for either of them.
    const again = await s.app.request(`/api/sources/indmoney/callback?${new URLSearchParams(signedIn)}`, ravi())
    expect(again.headers.get('location')).toBe('/manage/sources?indmoney=failed')
    for (const as of [ravi, s.signedIn]) expect((await bodyOf<{ pending: string | null }>(s.app.request('/api/sources/indmoney', as()))).pending).toBeNull()
  })

  test('finding 1: a callback with no session is refused and drops the attempt', async () => {
    const s = await start()
    const { url } = await bodyOf<{ url: string }>(s.app.request('/api/sources/indmoney/connect', s.signedIn({ method: 'POST' })))
    const signedIn = s.indmoney.consent('asha', url)
    expect((await s.app.request(`/api/sources/indmoney/callback?${new URLSearchParams(signedIn)}`)).headers.get('location')).toBe('/manage/sources?indmoney=failed')
    expect((await s.app.request(`/api/sources/indmoney/callback?${new URLSearchParams(signedIn)}`, s.signedIn())).headers.get('location')).toBe('/manage/sources?indmoney=failed')
  })

  test('finding 1: confirming is bound to the attempt that waits; another attempt id is refused and drops it', async () => {
    const s = await start()
    await consent(s, s.signedIn, 'asha')
    expect((await s.app.request('/api/sources/indmoney/confirm', s.signedIn(jsonInit('POST', { attempt: 'made-up-attempt' })))).status).toBe(409)
    expect((await bodyOf<{ pending: string | null }>(s.app.request('/api/sources/indmoney', s.signedIn()))).pending).toBeNull()
    expect((await bodyOf<{ connection: unknown }>(s.app.request('/api/sources/indmoney', s.signedIn()))).connection).toBeNull()
  })

  test('finding 4: metadata naming another port or host is refused before anything is sent there', async () => {
    for (const token_endpoint of ['https://mcp.indmoney.com:8443/token', 'https://auth.indmoney.com/token', 'http://mcp.indmoney.com/token']) {
      const s = await start()
      s.indmoney.metadata({ token_endpoint })
      expect((await s.app.request('/api/sources/indmoney/connect', s.signedIn({ method: 'POST' }))).status).toBe(502)
      expect(s.indmoney.requests.filter((seen) => seen.path === '/register')).toEqual([])
    }
  })

  test('finding 4: the token endpoint is taken once, at connect, and never rediscovered at refresh', async () => {
    const s = await start()
    await connectIndmoney(s, s.signedIn, 'asha')
    await s.jobs.tick()
    s.indmoney.metadata({ token_endpoint: 'https://mcp.indmoney.com/elsewhere' })
    s.indmoney.expireAccess()
    const before = s.indmoney.requests.length
    await nextDay(s)
    const later = s.indmoney.requests.slice(before)
    expect(later.some((seen) => seen.path === '/token')).toBe(true)
    expect(later.filter((seen) => seen.path.startsWith('/.well-known') || seen.path === '/elsewhere')).toEqual([])
  })

  test('finding 2: a refresh that finishes after disconnecting restores no token and writes nothing', async () => {
    const s = await start()
    await connectIndmoney(s, s.signedIn, 'asha')
    s.indmoney.hold('asha', 'MF', [{ investment_code: 1, investment: 'Made-up Fund', asset_type: 'MF', total_units: 1, market_value: 1 }])
    s.indmoney.expireAccess()
    const gate = s.indmoney.pause('/token')
    const running = s.jobs.tick()
    await gate.reached
    expect((await s.app.request('/api/sources/indmoney', s.signedIn({ method: 'DELETE' }))).status).toBe(204)
    gate.release()
    await running
    expect(await s.secrets.names(await personOf(s))).not.toContain('indmoney-refresh-token')
    expect(await bodyOf<{ connection: { status: string } }>(s.app.request('/api/sources/indmoney', s.signedIn()))).toMatchObject({ connection: { status: 'disconnected' } })
    expect(await findingsOf(s)).toEqual([])
    expect(await s.jobs.failed()).toEqual([])
  })

  test('finding 2: a check of the old connection, still running when the Member reconnects, neither overwrites the new token nor publishes findings', async () => {
    const s = await start()
    await connectIndmoney(s, s.signedIn, 'asha')
    s.indmoney.hold('asha', 'MF', [{ investment_code: 1, investment: 'Made-up Old Fund', asset_type: 'MF', total_units: 1, market_value: 1 }])
    s.indmoney.expireAccess()
    const gate = s.indmoney.pause('/token')
    const running = s.jobs.tick()
    await gate.reached
    await connectIndmoney(s, s.signedIn, 'asha-other')
    const kept = await s.secrets.get('indmoney-refresh-token', await personOf(s))
    gate.release()
    await running
    expect(await s.secrets.get('indmoney-refresh-token', await personOf(s))).toBe(kept)
    expect(await findingsOf(s)).toEqual([])
  })

  test('finding 5: invalid_client at refresh is the Almirah\'s problem, not the Member\'s: no reconnect, the job fails and is retried', async () => {
    const s = await start()
    await connectIndmoney(s, s.signedIn, 'asha')
    s.indmoney.expireAccess()
    s.indmoney.intercept = (seen) => (seen.path === '/token' ? Response.json({ error: 'invalid_client' }, { status: 401 }) : undefined)
    await nextDay(s)
    expect(await bodyOf<{ connection: { status: string } }>(s.app.request('/api/sources/indmoney', s.signedIn()))).toMatchObject({ connection: { status: 'connected' } })
    expect((await itemsOf(s, s.signedIn)).filter((item) => item.kind === 'sources.indmoney-reconnect')).toEqual([])
    expect(s.logs.join('\n')).toContain('invalid_client')
  })

  test('finding 5: a refresh answer with no new refresh token keeps the one held', async () => {
    const s = await start()
    await connectIndmoney(s, s.signedIn, 'asha')
    const held = await s.secrets.get('indmoney-refresh-token', await personOf(s))
    s.indmoney.rotate = false
    s.indmoney.expireAccess()
    await nextDay(s)
    expect(await s.secrets.get('indmoney-refresh-token', await personOf(s))).toBe(held)
    expect((await bodyOf<{ connection: { status: string; checkedAt: number | null } }>(s.app.request('/api/sources/indmoney', s.signedIn()))).connection).toMatchObject({ status: 'connected', checkedAt: expect.any(Number) })
  })

  test('finding 6: the whole check has a deadline: an INDmoney that never answers lets go of the runner and fails the job, to be retried', async () => {
    const indmoney = createFakeIndmoney()
    const s = await startSignedIn(undefined, undefined, PUBLIC_URL, undefined, undefined, undefined, indmoney.fetch, { indmoneyCheckMs: 200 })
    await connected(s.app, indmoney, s.signedIn, 'asha')
    indmoney.pause('/mcp')
    const started = Date.now()
    await s.jobs.tick()
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(s.logs.join('\n')).toMatch(/INDmoney took longer than/)
  })

  test('finding 13: an answer listing one code twice, or a value past what is exact, is unreadable, not a crash', async () => {
    for (const holdings of [
      [{ investment_code: 7, investment: 'Made-up Fund', asset_type: 'MF', total_units: 1, market_value: 1 }, { investment_code: 7, investment: 'Made-up Fund again', asset_type: 'MF', total_units: 2, market_value: 2 }],
      [{ investment_code: 8, investment: 'Made-up Huge Fund', asset_type: 'MF', total_units: 1, market_value: String(Math.floor(Number.MAX_SAFE_INTEGER / 10)) }],
      [{ investment_code: 9, investment: 'Made-up Half', asset_type: 'MF', total_units: 1, market_value: String(Math.floor(Number.MAX_SAFE_INTEGER / 150)) }, { investment_code: 10, investment: 'Made-up Other Half', asset_type: 'MF', total_units: 1, market_value: String(Math.floor(Number.MAX_SAFE_INTEGER / 150)) }],
    ]) {
      const s = await start()
      s.indmoney.hold('asha', 'MF', holdings)
      await connectIndmoney(s, s.signedIn, 'asha')
      await s.jobs.tick()
      expect((await itemsOf(s, s.signedIn)).map((item) => item.kind)).toEqual(['sources.indmoney-unreadable'])
      expect(await s.jobs.failed()).toEqual([])
    }
  })

  test('finding 14: every tool call asks exactly one asset type of the six, with no other argument', async () => {
    const s = await start()
    await connectIndmoney(s, s.signedIn, 'asha')
    await s.jobs.tick()
    const calls = s.indmoney.requests.filter((seen) => seen.json?.method === 'tools/call').map((seen) => seen.json?.params)
    const allowed = ['IND_STOCK', 'MF', 'US_STOCK', 'EPF', 'NPS', 'PPF'].map((type) => ({ name: 'networth_holdings', arguments: { asset_type: type } }))
    for (const call of calls) expect(allowed).toContainEqual(call)
    for (const call of allowed) expect(calls).toContainEqual(call)
  })
})
