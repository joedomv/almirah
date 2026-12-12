import { createHash, randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Kysely } from 'kysely'
import { backupsFirst } from '../backups/first.ts'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Database, Db } from '../db/open.ts'
import { DEMO_REFUSED } from '../demo.ts'
import type { Jobs } from '../jobs/jobs.ts'
import { outbound, type Outbound, type Reply } from '../outbound.ts'
import { anyone } from '../people/roles.ts'
import { viewerOf } from '../people/viewer.ts'
import { settled } from '../review/review.ts'
import { SafeError, safeMessage } from '../safe-error.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'
import type { Declaration, Scoped, Viewer, Visibility, Writer } from '../visibility/visibility.ts'

// The INDmoney Aggregator (HLD-23 to HLD-28, ADR 0005), as issue #21 recorded it: an MCP server at mcp.indmoney.com,
// whose OAuth server takes dynamic client registration, PKCE and a `resource`; a 3600 s access token and a refresh
// token. Each Member connects their own; the token is a secret of theirs (ADR 0007). Once a day their holdings are
// read with the one read-only tool and handed to the Area that compares them (`core.crossCheck`). INDmoney writes no
// record: what it answers is untrusted, bounded and checked against the recorded shapes before anything uses it.

/** The two read scopes, and nothing else, ever (HLD-23, acceptance 11). */
export const INDMONEY_SCOPE = 'portfolio:read market:read'
const SCOPES = INDMONEY_SCOPE.split(' ')
export const INDMONEY_MCP = 'https://mcp.indmoney.com/mcp'
/** The one tool called: it reads a portfolio's holdings of one asset type and changes nothing. */
const TOOL = 'networth_holdings'
/** The asset types the Cross-check uses: compared (HLD-24), or kept as Balance snapshots (HLD-26). */
export const ASSET_TYPES = ['IND_STOCK', 'MF', 'US_STOCK', 'EPF', 'NPS', 'PPF'] as const
export type AssetType = (typeof ASSET_TYPES)[number]
const WITH_UNITS: readonly AssetType[] = ['IND_STOCK', 'MF', 'US_STOCK']

/** The Almirah's one registered client (`{ clientId, clientSecret, redirectUri }`), and each Person's refresh token. */
const CLIENT = 'indmoney-client'
const REFRESH_TOKEN = 'indmoney-refresh-token'
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** How long a started consent, and an account waiting for its confirm, are kept. */
const WAIT = 10 * MINUTE
/** A reply is a portfolio's JSON: 2 MB is far above one family's, and 30 s far above a normal answer. */
const REPLY_BYTES = 2 * 1024 * 1024
const REPLY_MS = 20_000
/** The whole daily check of one Member, as #62's model trial bounds its run: it lets go of the shared runner by then (review finding 6). */
export const CHECK_MS = 90_000
/** The only origin the Almirah sends a code, a client secret or a token to: the one issue #21 recorded (review finding 4). */
const ORIGINS = ['https://mcp.indmoney.com']
const MAX_HOLDINGS = 2_000

/** Review items about the connection itself, each standing alone: raised once, while one waits it is not raised again. */
export const RECONNECT = 'sources.indmoney-reconnect'
export const UNREADABLE = 'sources.indmoney-unreadable'

/** What the confirm step says will be shared, and with whom (CAP-1's pattern). */
export const SHARES =
  'Once a day the Almirah reads your INDmoney holdings, with read-only access, and compares them with what it holds for you. Differences come to you alone in Notifications; your EPF, NPS and PPF values are kept as Balance snapshots. Nothing is ever written to INDmoney, and no other Member sees what it finds or whether you connected it.'

/** One holding as INDmoney states it, checked: its own code (not an ISIN), its name, units (for stocks and funds) and value in rupees. */
export interface AggregatorHolding {
  code: string
  name: string
  assetType: AssetType
  /** An exact decimal, as INDmoney states it; null for EPF, NPS and PPF. */
  units: string | null
  /** In paise. */
  valueMinor: number
}

/** Where the Area that keeps Holdings says how one Member's fetched holdings are compared, as that Member (HLD-24). */
export interface CrossChecks {
  /**
   * `still(write)`, called inside the transaction that writes the findings, says whether the connection the check began
   * with is still connected; when it is not, nothing may be written (review finding 2).
   */
  compare?: (scoped: Scoped<any>, holdings: AggregatorHolding[], still: (write: Writer<any>) => Promise<boolean>) => Promise<void>
}

type Tables = Pick<Database, 'indmoney_connection' | 'capture' | 'review_item' | 'member' | 'person'>

/** Only the Member's own: held for them, so no Guardian or other Member learns they connected (spec, Data). */
export const indmoneyTables: Record<string, Declaration> = {
  indmoney_connection: { owner: 'person_id', heldFor: 'person_id', goesWithOwner: true, example: { status: 'connected', connected_at: 0, issuer: 'https://mcp.indmoney.com', token_endpoint: 'https://mcp.indmoney.com/token', client_id: 'made-up-client' } },
}

/** INDmoney refused the token: the Member must sign in again (HLD-27). */
class Rejected extends SafeError {}
/** INDmoney answered in a shape the Almirah does not know: said once, plainly, and nothing is compared. */
class Unreadable extends SafeError {}
/** The connection a check began with was disconnected or replaced: the check stops and writes nothing (review finding 2). */
class Gone extends SafeError {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined)

/** Only the allowed origins, exactly (scheme, host and port), get a code, a client secret or a token (review finding 4). */
function indmoneyUrl(v: unknown) {
  const url = typeof v === 'string' ? URL.parse(v) : null
  if (!url || !ORIGINS.includes(url.origin)) throw new Unreadable('INDmoney named an address outside the one it is known at.')
  return url.href
}

const DECIMAL = /^\d{1,15}(\.\d{1,12})?$/
/** A non-negative figure as a JSON number or a decimal string (issue #21 recorded the fields, not their JSON types). */
const decimalOf = (v: unknown) => {
  const written = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : undefined
  return written !== undefined && DECIMAL.test(written) ? written : undefined
}
/** Rupees as written, to paise, rounding half up once; past what a number holds exactly, unreadable (review finding 13). */
const paiseOf = (rupees: string) => {
  const [whole = '0', fraction = ''] = rupees.split('.')
  const minor = BigInt(whole) * 100n + BigInt(`${fraction}00`.slice(0, 2)) + ((fraction[2] ?? '0') >= '5' ? 1n : 0n)
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new Unreadable('INDmoney stated a value too large to keep exactly.')
  return Number(minor)
}

/**
 * Review finding 13: a whole answer is used only when each code appears once in its asset type and every total the Cross-check
 * may add up stays exact.
 */
export function checkedWhole(all: AggregatorHolding[]) {
  const codes = new Set(all.map((holding) => `${holding.assetType} ${holding.code}`))
  if (codes.size !== all.length) throw new Unreadable('INDmoney listed one code twice.')
  if (all.reduce((sum, holding) => sum + BigInt(holding.valueMinor), 0n) > BigInt(Number.MAX_SAFE_INTEGER)) throw new Unreadable('INDmoney stated values too large to add up exactly.')
  return all
}

/** One `networth_holdings` reply, checked whole: JSON inside a string, a `holdings` list, each with the recorded fields. */
export function holdingsIn(result: unknown, assetType: AssetType): AggregatorHolding[] {
  const inner = isObject(result) && isObject(result.structuredContent) ? result.structuredContent.result : undefined
  if (typeof inner !== 'string' || (isObject(result) && result.isError === true)) throw new Unreadable(`INDmoney's ${assetType} answer had no result.`)
  let parsed: unknown
  try {
    parsed = JSON.parse(inner)
  } catch {
    throw new Unreadable(`INDmoney's ${assetType} answer was not JSON.`)
  }
  if (!isObject(parsed) || !Array.isArray(parsed.holdings) || parsed.holdings.length > MAX_HOLDINGS) throw new Unreadable(`INDmoney's ${assetType} answer had no holdings list.`)
  return parsed.holdings.map((holding: unknown) => {
    const code = isObject(holding) && (typeof holding.investment_code === 'number' ? String(holding.investment_code) : text(holding.investment_code, 64))
    const name = isObject(holding) ? text(holding.investment) : undefined
    const value = isObject(holding) ? decimalOf(holding.market_value) : undefined
    const units = isObject(holding) && WITH_UNITS.includes(assetType) ? decimalOf(holding.total_units) : null
    if (!code || !name || value === undefined || units === undefined) throw new Unreadable(`A holding in INDmoney's ${assetType} answer was not in the known shape.`)
    return { code, name, assetType, units, valueMinor: paiseOf(value) }
  })
}

/** A JSON-RPC reply, sent as JSON or as one server-sent event (MCP's Streamable HTTP). */
function messageOf(reply: Reply): unknown {
  const body = reply.body.toString('utf8')
  const data = reply.headers?.get('content-type')?.includes('text/event-stream')
    ? body
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5))
        .pop()
    : body
  try {
    return JSON.parse(data ?? '')
  } catch {
    throw new Unreadable('INDmoney answered something that is not JSON.')
  }
}

export interface IndmoneyOptions {
  db: Db
  core: Core
  visibility: Visibility
  secrets: Secrets
  jobs: Jobs
  /** How INDmoney is reached; tests pass a fake's. */
  fetch: typeof fetch
  publicUrl: string | undefined
  log: (line: string) => void
  now: () => number
  backupsChosen: () => Promise<boolean>
  demo: () => Promise<boolean>
  crossChecks: CrossChecks
  /** The Person signed in with these request headers, if any: INDmoney's redirect must come back to them (review finding 1). */
  sessionOf: (headers: Headers) => Promise<string | undefined>
  /** The whole check's deadline; tests shorten it. */
  checkMs?: number
}

/** Where a sign-in was begun: the endpoints and client it was begun with are the ones it ends with (review finding 4). */
interface Bound {
  issuer: string
  token: string
  clientId: string
}

/** OAuth errors that mean the Member's grant is gone, so only they can mend it by connecting again (RFC 6749, 5.2). */
const MEMBER_MUST_RECONNECT = 'invalid_grant'
/** Other OAuth errors, said by name in the log; anything else by status only (review finding 5). */
const OAUTH_ERRORS = ['invalid_request', 'invalid_client', 'unauthorized_client', 'unsupported_grant_type', 'invalid_scope']

/** `/api/sources/indmoney`: connect, confirm, disconnect (HLD-23); and the daily check of each connected Member (HLD-24). */
export async function indmoneyRoutes({ db, core, visibility, secrets, jobs, fetch, publicUrl, log, now, backupsChosen, demo, crossChecks, sessionOf, checkMs = CHECK_MS }: IndmoneyOptions) {
  const get: Outbound = outbound(fetch, { maxBytes: REPLY_BYTES, timeoutMs: REPLY_MS })
  // Sign-ins begun, by OAuth `state`: the attempt, who began it, their PKCE verifier, redirect URI and endpoints. Memory only.
  const started = new Map<string, Bound & { attempt: string; personId: string; verifier: string; redirectUri: string; until: number }>()
  // Signed in on INDmoney, waiting for the Member to confirm that attempt in the app.
  const pending = new Map<string, Bound & { attempt: string; refreshToken: string; accessToken: string; expiresIn: number; until: number }>()
  // Access tokens by connection, in memory only (as Gmail's).
  const access = new Map<string, { token: string; until: number }>()
  // The check running for each connection: disconnecting or replacing it cancels the check (review finding 2).
  const running = new Map<string, AbortController>()

  const reply = async (url: string, init: Parameters<Outbound>[1]) => {
    const answer = await get(url, init)
    if (answer.status === 401) throw new Rejected('INDmoney refused the token.')
    if (answer.status >= 400) throw new SafeError(`INDmoney answered ${answer.status}.`)
    return messageOf(answer)
  }
  const form = (fields: Record<string, string>, signal?: AbortSignal) => ({ method: 'POST' as const, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(fields).toString(), signal })

  /** INDmoney's OAuth endpoints, from its protected-resource metadata, then its authorization server's (RFC 9728, RFC 8414). Asked only when a sign-in begins. */
  const endpoints = async () => {
    const resource = await reply(`${new URL(INDMONEY_MCP).origin}/.well-known/oauth-protected-resource/mcp`, {})
    const server = isObject(resource) && Array.isArray(resource.authorization_servers) ? indmoneyUrl(resource.authorization_servers[0]).replace(/\/$/, '') : undefined
    if (!server) throw new Unreadable('INDmoney named no authorization server.')
    const meta = await reply(`${server}/.well-known/oauth-authorization-server`, {})
    if (!isObject(meta)) throw new Unreadable('INDmoney\'s authorization server sent no metadata.')
    return { issuer: indmoneyUrl(isObject(meta) && typeof meta.issuer === 'string' ? meta.issuer : server), authorize: indmoneyUrl(meta.authorization_endpoint), token: indmoneyUrl(meta.token_endpoint), register: indmoneyUrl(meta.registration_endpoint) }
  }

  // Registered once for the Almirah and kept as its secret; again only if the redirect URI or issuer changed.
  let registering: Promise<{ clientId: string; clientSecret: string }> | undefined
  const client = (redirectUri: string, register: string, issuer: string) =>
    (registering ??= (async () => {
      const kept: unknown = JSON.parse((await secrets.get(CLIENT, ALMIRAH)) ?? 'null')
      if (isObject(kept) && kept.redirectUri === redirectUri && kept.issuer === issuer && typeof kept.clientId === 'string' && typeof kept.clientSecret === 'string') return { clientId: kept.clientId, clientSecret: kept.clientSecret }
      const made = await reply(register, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ client_name: 'Almirah', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'client_secret_post', scope: INDMONEY_SCOPE }),
      })
      const clientId = isObject(made) ? text(made.client_id) : undefined
      if (!clientId || !isObject(made)) throw new Unreadable('INDmoney did not register the Almirah.')
      const registered = { clientId, clientSecret: typeof made.client_secret === 'string' ? made.client_secret : '' }
      await secrets.set(CLIENT, ALMIRAH, JSON.stringify({ ...registered, redirectUri, issuer }))
      return registered
    })().finally(() => {
      registering = undefined
    }))
  /** The client secret of the registration a connection was made with; gone if the Almirah registered again since. */
  const secretOf = async (clientId: string) => {
    const kept: unknown = JSON.parse((await secrets.get(CLIENT, ALMIRAH)) ?? 'null')
    if (!isObject(kept) || kept.clientId !== clientId || typeof kept.clientSecret !== 'string') throw new Rejected('The Almirah registered with INDmoney again since this connection was made.')
    return kept.clientSecret
  }

  /** A token answer, checked: never more than the two read scopes is accepted. A refresh may keep its refresh token (review finding 5). */
  const tokensOf = (answer: unknown, keep?: string) => {
    const accessToken = isObject(answer) ? text(answer.access_token, 4096) : undefined
    const refreshToken = (isObject(answer) ? text(answer.refresh_token, 4096) : undefined) ?? keep
    const expiresIn = isObject(answer) && typeof answer.expires_in === 'number' ? answer.expires_in : 3600
    const scope = isObject(answer) && typeof answer.scope === 'string' ? answer.scope.split(' ').filter(Boolean) : SCOPES
    if (!accessToken || !refreshToken) throw new Unreadable('INDmoney sent no tokens.')
    if (scope.some((granted) => !SCOPES.includes(granted))) throw new Unreadable('INDmoney granted more than read access.')
    return { accessToken, refreshToken, expiresIn }
  }

  type Connection = { id: string; person_id: string; token_endpoint: string; client_id: string }
  /** Whether the connection a piece of work began with is still that one, connected: read inside the write's own transaction. */
  const stillOf = (connectionId: string) => async (write: Pick<Writer<Tables>, 'selectFrom'>) =>
    (await write.selectFrom('indmoney_connection').select('id').where('id', '=', connectionId).where('status', '=', 'connected').executeTakeFirst()) !== undefined
  /** Runs `work` in one transaction as the Member, only while the connection is still the one the check began with. */
  const whileStill = async (viewer: Viewer, connectionId: string, work: (write: Writer<Tables>, trx: Kysely<Database>) => Promise<void>) =>
    db.transaction().execute(async (trx) => {
      const write = visibility.writerIn<Tables>(viewer, trx)
      if (!(await stillOf(connectionId)(write))) throw new Gone('The INDmoney connection was disconnected or replaced.')
      await work(write, trx)
    })

  /** An access token for a connection: kept in memory, else from the Member's refresh token, at the token endpoint it was made with. */
  const accessFor = async (viewer: Viewer, connection: Connection, signal: AbortSignal, fresh = false) => {
    const held = access.get(connection.id)
    if (held && !fresh && held.until > now()) return held.token
    const refreshToken = await secrets.get(REFRESH_TOKEN, viewer.personId)
    if (!refreshToken) throw new Rejected('No INDmoney token is kept.')
    const answer = await get(connection.token_endpoint, form({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: connection.client_id, client_secret: await secretOf(connection.client_id), resource: INDMONEY_MCP }, signal))
    if (answer.status >= 400) {
      let said: unknown
      try {
        said = messageOf(answer)
      } catch {
        said = undefined
      }
      const error = isObject(said) && typeof said.error === 'string' ? said.error : ''
      if (error === MEMBER_MUST_RECONNECT) throw new Rejected('INDmoney refused the refresh token.')
      throw new SafeError(`INDmoney refused a refresh: ${OAUTH_ERRORS.includes(error) ? error : `status ${answer.status}`}.`)
    }
    const tokens = tokensOf(messageOf(answer), refreshToken)
    // Saved only while the connection is the one this check began with: a disconnect meanwhile keeps it deleted.
    if (tokens.refreshToken !== refreshToken) await whileStill(viewer, connection.id, (_write, trx) => secrets.set(REFRESH_TOKEN, viewer.personId, tokens.refreshToken, trx))
    access.set(connection.id, { token: tokens.accessToken, until: now() + (tokens.expiresIn - 60) * 1000 })
    return tokens.accessToken
  }

  /** One MCP session: initialize, then the one read-only tool for each asset type (issue #21's recorded calls). */
  const holdingsWith = async (token: string, signal: AbortSignal) => {
    let session: string | undefined
    let id = 0
    const rpc = async (method: string, params: unknown, notify = false) => {
      const answer = await get(INDMONEY_MCP, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session && { 'mcp-session-id': session }) },
        body: JSON.stringify({ jsonrpc: '2.0', method, ...(params !== undefined && { params }), ...(!notify && { id: ++id }) }),
        signal,
      })
      if (answer.status === 401) throw new Rejected('INDmoney refused the token.')
      if (answer.status >= 400) throw new SafeError(`INDmoney answered ${answer.status}.`)
      session = answer.headers?.get('mcp-session-id') ?? session
      if (notify) return undefined
      const message = messageOf(answer)
      if (!isObject(message) || 'error' in message || !('result' in message)) throw new Unreadable(`INDmoney's MCP server refused ${method}.`)
      return message.result
    }
    await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'almirah', version: '1' } })
    await rpc('notifications/initialized', undefined, true)
    const all: AggregatorHolding[] = []
    for (const assetType of ASSET_TYPES) all.push(...holdingsIn(await rpc('tools/call', { name: TOOL, arguments: { asset_type: assetType } }), assetType))
    return checkedWhole(all)
  }

  const activeMember = (personId: string, within: Kysely<Database> = db) =>
    within.selectFrom('member').select(['personId', 'role']).where('personId', '=', personId).where('left_at', 'is', null).executeTakeFirst()

  /** A standing item about the connection: raised for its Member unless one of the kind already waits for them. */
  const raise = async (write: Writer<Tables>, personId: string, kind: string, words: string) => {
    if (await write.selectFrom('review_item').select('id').where('kind', '=', kind).where('person_id', '=', personId).executeTakeFirst()) return
    const captureId = newId()
    await write.insert('capture', { id: captureId, kind, person_id: personId, private: 1, source: 'indmoney', raw_text: words, fields: null, produced_by: null, status: 'review' })
    await write.insert('review_item', { id: newId(), capture_id: captureId, person_id: personId, kind })
  }
  const clear = async (write: Writer<Tables>, personId: string, kind: string) => {
    const item = await write.selectFrom('review_item').select(['id', 'capture_id']).where('kind', '=', kind).where('person_id', '=', personId).executeTakeFirst()
    if (item) await settled(write, item, 'merged')
  }
  /** Stops the check running for a connection, if any: it writes nothing after (review finding 2). */
  const cancel = (connectionId: string | undefined) => {
    if (!connectionId) return
    running.get(connectionId)?.abort()
    access.delete(connectionId)
  }

  // HLD-24: once a day, each connected Member's check, as a job of their own (Status shows its failure to them alone).
  jobs.define('indmoney-check-all', async () => {
    // Final review, privacy 9: with nothing backed up and no "later", no value is imported.
    if (!(await backupsChosen())) return
    const connected = await db.selectFrom('indmoney_connection').select(['id', 'person_id']).where('status', '=', 'connected').execute()
    for (const connection of connected) await jobs.enqueue('indmoney-check', { personId: connection.person_id, connectionId: connection.id })
  })
  await jobs.every('indmoney-check-all', DAY)

  jobs.define<{ personId: string; connectionId: string }>('indmoney-check', async ({ personId, connectionId }) => {
    const member = await activeMember(personId)
    if (!member) return
    const viewer = await viewerOf(db, member)
    const scoped = visibility.scoped<Tables>(viewer)
    const connection = await scoped.selectFrom('indmoney_connection').select(['id', 'person_id', 'token_endpoint', 'client_id']).where('id', '=', connectionId).where('status', '=', 'connected').executeTakeFirst()
    if (!connection) return
    const cancelled = new AbortController()
    running.set(connectionId, cancelled)
    // Review finding 6: one deadline for the whole check, so it never holds the shared runner longer.
    const deadline = AbortSignal.timeout(checkMs)
    const signal = AbortSignal.any([cancelled.signal, deadline])
    try {
      let holdings: AggregatorHolding[]
      try {
        try {
          holdings = await holdingsWith(await accessFor(viewer, connection, signal), signal)
        } catch (e) {
          // An access token that ran out early: once more with a fresh one.
          if (!(e instanceof Rejected) || signal.aborted) throw e
          holdings = await holdingsWith(await accessFor(viewer, connection, signal, true), signal)
        }
      } catch (e) {
        if (cancelled.signal.aborted || e instanceof Gone) return
        if (deadline.aborted) throw new SafeError(`INDmoney took longer than ${Math.round(checkMs / 1000)} s to answer the whole check.`)
        if (e instanceof Rejected) {
          // HLD-27: the checks stop for this Member until they connect again.
          access.delete(connectionId)
          await whileStill(viewer, connectionId, async (write) => {
            await write.update('indmoney_connection', connectionId, { status: 'rejected', rejected_at: now() })
            await raise(write, personId, RECONNECT, 'INDmoney no longer accepts this connection. Reconnect INDmoney in Manage → Sources.')
          }).catch((gone: unknown) => {
            if (!(gone instanceof Gone)) throw gone
          })
          log('An INDmoney connection was refused; its Member is asked to reconnect.')
          return
        }
        if (e instanceof Unreadable) {
          await whileStill(viewer, connectionId, (write) => raise(write, personId, UNREADABLE, "INDmoney's answer could not be read, so your holdings were not checked. The Almirah tries again tomorrow.")).catch((gone: unknown) => {
            if (!(gone instanceof Gone)) throw gone
          })
          log(`INDmoney's answer could not be read: ${safeMessage(e)}`)
          return
        }
        throw e
      }
      if (signal.aborted) return
      await crossChecks.compare?.(scoped, holdings, stillOf(connectionId))
      await whileStill(viewer, connectionId, async (write) => {
        await write.update('indmoney_connection', connectionId, { checked_at: now() })
        await clear(write, personId, UNREADABLE)
      }).catch((gone: unknown) => {
        if (!(gone instanceof Gone)) throw gone
      })
    } finally {
      if (running.get(connectionId) === cancelled) running.delete(connectionId)
    }
  })

  const redirectUriFor = (requestUrl: string) => `${publicUrl ?? new URL(requestUrl).origin}/api/sources/indmoney/callback`
  const back = (outcome: 'confirm' | 'failed') => `/manage/sources?indmoney=${outcome}`
  const pendingFor = (personId: string) => {
    const entry = pending.get(personId)
    if (entry && entry.until < now()) pending.delete(personId)
    return pending.get(personId)
  }

  return (
    new Hono<SignedIn<Tables>>()
      // The Member's own connection, and the sign-in waiting for their confirm, by its attempt. No other Member's is ever read.
      .get('/', core.signedIn<Tables>(), async (c) => {
        const row = await c.var.scoped.selectFrom('indmoney_connection').select(['status', 'connected_at', 'checked_at', 'rejected_at']).where('person_id', '=', c.var.viewer.personId).executeTakeFirst()
        const connection = row ? { status: row.status, connectedAt: row.connected_at, checkedAt: row.checked_at, rejectedAt: row.rejected_at } : null
        return c.json({ connection, pending: pendingFor(c.var.viewer.personId)?.attempt ?? null, shares: SHARES, redirectUri: redirectUriFor(c.req.url) }, 200)
      })
      .post('/connect', core.signedIn<Tables>(), async (c) => {
        if (await demo()) return c.json({ error: DEMO_REFUSED }, 409)
        if (!(await backupsChosen())) return c.json(backupsFirst, 409)
        const redirectUri = redirectUriFor(c.req.url)
        const { protocol, hostname } = new URL(redirectUri)
        if (protocol !== 'https:' && hostname !== 'localhost') return c.json({ error: 'INDmoney sends people back only to an https address. Set PUBLIC_URL to the Almirah\'s https address first.' }, 409)
        try {
          const { issuer, authorize, token, register } = await endpoints()
          const { clientId } = await client(redirectUri, register, issuer)
          const state = randomBytes(16).toString('hex')
          const verifier = randomBytes(32).toString('base64url')
          started.set(state, { attempt: newId(), personId: c.var.viewer.personId, verifier, redirectUri, issuer, token, clientId, until: now() + WAIT })
          const url = new URL(authorize)
          for (const [key, value] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope: INDMONEY_SCOPE, state, resource: INDMONEY_MCP, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' })) url.searchParams.set(key, value)
          return c.json({ url: url.href }, 200)
        } catch (e) {
          log(`INDmoney could not be reached to connect: ${safeMessage(e)}`)
          return c.json({ error: 'INDmoney could not be reached. Try again later.' }, 502)
        }
      })
      // INDmoney's redirect. It must come back to a browser signed in as the Member who began this attempt; anything else is
      // refused, and the attempt is dropped (review finding 1). It connects nothing: the Member confirms in the app.
      .get('/callback', anyone, async (c) => {
        const state = c.req.query('state') ?? ''
        const entry = started.get(state)
        started.delete(state)
        const code = c.req.query('code')
        const who = await sessionOf(c.req.raw.headers)
        if (!entry || entry.until < now() || !code || who !== entry.personId || !(await activeMember(entry.personId))) return c.redirect(back('failed'))
        try {
          const tokens = tokensOf(await reply(entry.token, form({ grant_type: 'authorization_code', code, redirect_uri: entry.redirectUri, client_id: entry.clientId, client_secret: await secretOf(entry.clientId), code_verifier: entry.verifier, resource: INDMONEY_MCP })))
          pending.set(entry.personId, { attempt: entry.attempt, issuer: entry.issuer, token: entry.token, clientId: entry.clientId, ...tokens, until: now() + WAIT })
          return c.redirect(back('confirm'))
        } catch (e) {
          log(`INDmoney's sign-in could not be completed: ${safeMessage(e)}`)
          return c.redirect(back('failed'))
        }
      })
      // The confirm step, bound to the attempt it names: only this keeps the token and starts the checks.
      .post(
        '/confirm',
        core.signedIn<Tables>(),
        validator('json', (body: unknown, c) => {
          if (typeof body !== 'object' || body === null || Array.isArray(body)) return c.json({ error: 'Send a JSON object.' }, 400)
          const { attempt }: Record<string, unknown> = { ...body }
          if (typeof attempt !== 'string') return c.json({ error: 'attempt is the sign-in waiting to be connected.' }, 400)
          return { attempt }
        }),
        async (c) => {
          if (await demo()) return c.json({ error: DEMO_REFUSED }, 409)
          if (!(await backupsChosen())) return c.json(backupsFirst, 409)
          const { viewer } = c.var
          const waiting = pendingFor(viewer.personId)
          pending.delete(viewer.personId)
          if (!waiting) return c.json({ error: 'No INDmoney account is waiting to be connected. Connect INDmoney again.' }, 404)
          if (waiting.attempt !== c.req.valid('json').attempt) return c.json({ error: 'That is not the INDmoney sign-in that was waiting. Connect INDmoney again.' }, 409)
          const id = newId()
          const old = await db.transaction().execute(async (trx) => {
            const write = visibility.writerIn<Tables>(viewer, trx)
            if (!(await activeMember(viewer.personId, trx))) return undefined
            // A new connection each time, so a check begun for the old one cannot write as the new one.
            const replaced = await write.selectFrom('indmoney_connection').select('id').where('person_id', '=', viewer.personId).executeTakeFirst()
            if (replaced) await write.delete('indmoney_connection', replaced.id)
            await write.insert('indmoney_connection', { id, person_id: viewer.personId, status: 'connected', connected_at: now(), checked_at: null, rejected_at: null, issuer: waiting.issuer, token_endpoint: waiting.token, client_id: waiting.clientId })
            await secrets.set(REFRESH_TOKEN, viewer.personId, waiting.refreshToken, trx)
            await clear(write, viewer.personId, RECONNECT)
            await jobs.enqueue('indmoney-check', { personId: viewer.personId, connectionId: id }, trx)
            return { replaced: replaced?.id }
          })
          if (!old) return c.json({ error: 'You have left this Almirah.' }, 410)
          cancel(old.replaced)
          access.set(id, { token: waiting.accessToken, until: now() + (waiting.expiresIn - 60) * 1000 })
          return c.json({ connected: true }, 200)
        },
      )
      .delete('/pending', core.signedIn<Tables>(), (c) => {
        pending.delete(c.var.viewer.personId)
        return c.body(null, 204)
      })
      // The switch: the token goes, any check running stops, and no further request is made for this Member.
      .delete('/', core.signedIn<Tables>(), async (c) => {
        const { viewer } = c.var
        pending.delete(viewer.personId)
        const mine = await db.transaction().execute(async (trx) => {
          const write = visibility.writerIn<Tables>(viewer, trx)
          await secrets.delete(REFRESH_TOKEN, viewer.personId, trx)
          const connection = await write.selectFrom('indmoney_connection').select('id').where('person_id', '=', viewer.personId).executeTakeFirst()
          if (connection) await write.update('indmoney_connection', connection.id, { status: 'disconnected' })
          return connection?.id
        })
        cancel(mine)
        return c.body(null, 204)
      })
  )
}
