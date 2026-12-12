import { createHash, randomBytes } from 'node:crypto'

// For tests only: a fake of INDmoney's MCP server and its OAuth server, as `fetch`, shaped like what issue #21 recorded
// on 2026-12-06 and 2026-12-09: protected-resource metadata pointing at an authorization server with dynamic client
// registration, PKCE (S256) and a `resource` parameter; an access token of 3600 s with a refresh token that may rotate;
// MCP over HTTP (JSON-RPC, an `mcp-session-id`); every tool's result is JSON inside a string, in
// `structuredContent.result`. Every figure here is made up.

export const INDMONEY_MCP = 'https://mcp.indmoney.com/mcp'
const ORIGIN = 'https://mcp.indmoney.com'

/** One holding as `networth_holdings` lists it (issue #21, second run). Only the fields the Almirah reads are required here. */
export interface FakeHolding {
  investment_code: string | number
  investment: string
  asset_type: string
  total_units?: number | null
  market_value: number
  [field: string]: unknown
}

/** The JSON bodies the Almirah sends: a JSON-RPC message to the MCP server, or a client registration. */
interface SentJson {
  id?: number
  method?: string
  params?: { name?: string; arguments?: Record<string, unknown> }
  redirect_uris?: string[]
  scope?: string
}

/** Every request the fake saw, for acceptance 11: what was asked for, of which endpoint. */
export interface SeenRequest {
  method: string
  path: string
  /** The query string's parameters, or a form body's. */
  params: Record<string, string>
  /** A JSON body, parsed. */
  json?: SentJson
  authorization?: string
}

interface Account {
  holdings: Map<string, unknown>
}

export function createFakeIndmoney({ sse = false }: { sse?: boolean } = {}) {
  const accounts = new Map<string, Account>()
  const clients = new Map<string, { secret: string; redirectUris: string[] }>()
  const codes = new Map<string, { account: string; clientId: string; redirectUri: string; challenge: string; scope: string }>()
  const access = new Map<string, string>()
  const refresh = new Map<string, string>()
  const sessions = new Set<string>()
  const requests: SeenRequest[] = []
  /** Answers a request before the fake does, when it returns one: INDmoney misbehaving. */
  let intercept: (seen: SeenRequest) => Response | undefined = () => undefined
  /** Fields of the authorization server's metadata a test changed. */
  let changed: Record<string, string> = {}
  /** Whether a refresh issues a new refresh token (OAuth 2.1 lets a server keep the old one). */
  let rotate = true
  /** Requests held back until a test lets them go, by path: each is held once. */
  const paused = new Map<string, { reached: () => void; released: Promise<void> }>()

  const accountOf = (name: string) => {
    const found = accounts.get(name) ?? { holdings: new Map() }
    accounts.set(name, found)
    return found
  }
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
  const token = () => randomBytes(12).toString('hex')
  const issue = (account: string, scope: string, keep?: string) => {
    const a = token()
    const r = keep ?? token()
    access.set(a, account)
    refresh.set(r, account)
    return json({ access_token: a, token_type: 'Bearer', expires_in: 3600, ...(keep === undefined && { refresh_token: r }), scope })
  }

  const mcp = (seen: SeenRequest) => {
    const account = access.get((seen.authorization ?? '').replace(/^Bearer /, ''))
    if (!account) return json({ error: 'invalid_token' }, 401)
    const message = seen.json ?? {}
    if (message.id === undefined) return new Response(null, { status: 202 })
    const reply = (result: unknown, headers: Record<string, string> = {}) => {
      const body = { jsonrpc: '2.0', id: message.id, result }
      if (!sse) return json(body, 200, headers)
      return new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, { headers: { 'content-type': 'text/event-stream', ...headers } })
    }
    if (message.method === 'initialize') {
      const session = token()
      sessions.add(session)
      return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'made-up indmoney', version: '0' } }, { 'mcp-session-id': session })
    }
    if (message.method === 'tools/call' && message.params?.name === 'networth_holdings') {
      const type = String(message.params.arguments?.asset_type ?? '')
      const held = accountOf(account).holdings.get(type) ?? { holdings: [], asset_summary: { total_current_value: 0 } }
      const text = typeof held === 'string' ? held : JSON.stringify(held)
      return reply({ content: [{ type: 'text', text }], structuredContent: { result: text }, isError: false })
    }
    return json({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
  }

  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === 'string' ? init.body : ''
    const form = headers.get('content-type')?.includes('application/x-www-form-urlencoded') ? Object.fromEntries(new URLSearchParams(body)) : {}
    const seen: SeenRequest = { method, path: url.pathname, params: { ...Object.fromEntries(url.searchParams), ...form }, ...(headers.get('content-type')?.includes('json') && body && { json: JSON.parse(body) }), ...(headers.get('authorization') && { authorization: headers.get('authorization')! }) }
    requests.push(seen)
    if (url.origin !== ORIGIN) throw new TypeError('fetch failed')
    const pause = paused.get(url.pathname)
    if (pause) {
      paused.delete(url.pathname)
      pause.reached()
      // Held until released, or until the Almirah gives up on it, as a real request would be.
      await new Promise<void>((resolve, reject) => {
        pause.released.then(resolve, reject)
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })
    }
    if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
    const intercepted = intercept(seen)
    if (intercepted) return intercepted
    if (method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource/mcp') return json({ resource: INDMONEY_MCP, authorization_servers: [ORIGIN] })
    if (method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server')
      return json({ issuer: ORIGIN, authorization_endpoint: `${ORIGIN}/authorize`, token_endpoint: `${ORIGIN}/token`, registration_endpoint: `${ORIGIN}/register`, scopes_supported: ['portfolio:read', 'market:read', 'insights:write'], code_challenge_methods_supported: ['S256'], response_types_supported: ['code'], ...changed })
    if (method === 'POST' && url.pathname === '/register') {
      const asked = seen.json ?? {}
      const id = `made-up-client-${clients.size + 1}`
      const secret = token()
      clients.set(id, { secret, redirectUris: asked.redirect_uris ?? [] })
      return json({ client_id: id, client_secret: secret, redirect_uris: asked.redirect_uris, token_endpoint_auth_method: 'client_secret_post' }, 201)
    }
    if (method === 'POST' && url.pathname === '/token') {
      const p = seen.params
      const client = clients.get(p.client_id ?? '')
      if (!client || client.secret !== p.client_secret) return json({ error: 'invalid_client' }, 401)
      if (p.grant_type === 'authorization_code') {
        const code = codes.get(p.code ?? '')
        codes.delete(p.code ?? '')
        const challenge = createHash('sha256').update(p.code_verifier ?? '').digest('base64url')
        if (!code || code.clientId !== p.client_id || code.redirectUri !== p.redirect_uri || code.challenge !== challenge) return json({ error: 'invalid_grant' }, 400)
        return issue(code.account, code.scope)
      }
      if (p.grant_type === 'refresh_token') {
        const account = refresh.get(p.refresh_token ?? '')
        if (!account) return json({ error: 'invalid_grant' }, 400)
        if (!rotate) return issue(account, 'portfolio:read market:read', p.refresh_token)
        refresh.delete(p.refresh_token!)
        return issue(account, 'portfolio:read market:read')
      }
      return json({ error: 'unsupported_grant_type' }, 400)
    }
    if (method === 'POST' && url.pathname === '/mcp') return mcp(seen)
    return json({ error: 'not_found' }, 404)
  }

  return {
    fetch,
    requests,
    /**
     * The account holder signs in on INDmoney (OTP and MPIN) at the consent URL the Almirah gave: returns the code INDmoney
     * sends back to the redirect URI, bound to that client, redirect URI and PKCE challenge, and the URL's `state`.
     */
    consent(account: string, consentUrl: string) {
      const url = new URL(consentUrl)
      const p = url.searchParams
      const client = clients.get(p.get('client_id') ?? '')
      if (url.origin + url.pathname !== `${ORIGIN}/authorize` || !client || !client.redirectUris.includes(p.get('redirect_uri') ?? '') || p.get('code_challenge_method') !== 'S256') throw new Error('INDmoney would refuse this consent URL.')
      const code = token()
      codes.set(code, { account, clientId: p.get('client_id')!, redirectUri: p.get('redirect_uri')!, challenge: p.get('code_challenge') ?? '', scope: p.get('scope') ?? '' })
      return { code, state: p.get('state') ?? '' }
    },
    /** What `networth_holdings` answers for one asset type of one account: holdings, or any other value as the shape changed. */
    hold(account: string, assetType: string, holdings: FakeHolding[] | unknown) {
      accountOf(account).holdings.set(assetType, Array.isArray(holdings) ? { holdings, asset_summary: { total_current_value: 0 } } : holdings)
    },
    /** The account holder signed out everywhere, or the session ended: every token of the account stops working. */
    revoke(account: string) {
      for (const map of [access, refresh]) for (const [key, owner] of map) if (owner === account) map.delete(key)
    },
    /** Expires every access token, so the next use needs the refresh token. */
    expireAccess() {
      access.clear()
    },
    registrations: () => clients.size,
    /** Changes the authorization server's metadata from now on, such as its token endpoint. */
    metadata(fields: Record<string, string>) {
      changed = { ...changed, ...fields }
    },
    set rotate(on: boolean) {
      rotate = on
    },
    /** Holds the next request to `path`: `reached` resolves once it arrives; it is answered after `release()`. */
    pause(path: string) {
      let reached!: () => void
      let release!: () => void
      const arrived = new Promise<void>((resolve) => (reached = resolve))
      paused.set(path, { reached: () => reached(), released: new Promise<void>((resolve) => (release = resolve)) })
      return { reached: arrived, release: () => release() }
    },
    set intercept(fn: (seen: SeenRequest) => Response | undefined) {
      intercept = fn
    },
  }
}

export type FakeIndmoney = ReturnType<typeof createFakeIndmoney>
