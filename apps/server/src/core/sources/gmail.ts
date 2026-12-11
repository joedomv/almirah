// The calls the Almirah makes to Google: OAuth 2.0 for a web server app, and the Gmail API (ADR 0005).
// `fetch` is passed in, so tests use the fake in `fake-google.ts`.

import { SafeError } from '../safe-error.ts'

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.modify'
const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN = 'https://oauth2.googleapis.com/token'
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
/** No call to Google may hold the job runner longer than this. */
const TIMEOUT = 30_000

/** Gmail answered with an error status, which the caller may act on (a message gone, a page token it no longer knows). */
export class GmailError extends SafeError {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

/** Google refused the token: the Member must connect again (CAP-4). */
export class Rejected extends SafeError {}

export interface GoogleClient {
  id: string
  secret: string
}

/** The address of Google's consent screen: `gmail.modify` only (CAP-1), and offline, so a refresh token comes back. */
export function consentUrl(client: GoogleClient, redirectUri: string, state: string): string {
  const query = new URLSearchParams({ client_id: client.id, redirect_uri: redirectUri, response_type: 'code', scope: GMAIL_SCOPE, access_type: 'offline', prompt: 'consent', state })
  return `${AUTHORIZE}?${query}`
}

interface Token {
  access_token: string
  expires_in: number
  refresh_token?: string
}

async function token(fetch: typeof globalThis.fetch, client: GoogleClient, grant: Record<string, string>): Promise<Token> {
  const res = await fetch(TOKEN, { method: 'POST', body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...grant }), signal: AbortSignal.timeout(TIMEOUT) })
  const body: { error?: string } & Partial<Token> = await res.json().catch(() => ({}))
  // invalid_grant: the refresh token was revoked, expired (7 days for a client in Testing), or replaced (OPS-37).
  if (body.error === 'invalid_grant') throw new Rejected('Google no longer accepts this connection.')
  // Google's error codes are fixed words, safe to log; anything else it sent is not repeated.
  const code = typeof body.error === 'string' && /^[a-z_]+$/.test(body.error) ? ` ${body.error}` : ''
  if (!res.ok || typeof body.access_token !== 'string') throw new SafeError(`Google's token endpoint answered ${res.status}${code}.`)
  return { access_token: body.access_token, expires_in: Number(body.expires_in ?? 0), refresh_token: body.refresh_token }
}

/** Trades the code from the consent screen for tokens. */
export const exchangeCode = (fetch: typeof globalThis.fetch, client: GoogleClient, code: string, redirectUri: string) =>
  token(fetch, client, { grant_type: 'authorization_code', code, redirect_uri: redirectUri })

/** A fresh access token from the refresh token. Throws `Rejected` when Google refuses it. */
export const refreshAccess = (fetch: typeof globalThis.fetch, client: GoogleClient, refreshToken: string) =>
  token(fetch, client, { grant_type: 'refresh_token', refresh_token: refreshToken })

export interface Message {
  id: string
  labelIds?: string[]
  payload?: MessagePart
}

export interface MessagePart {
  mimeType?: string
  headers?: { name: string; value: string }[]
  filename?: string
  body?: { data?: string; attachmentId?: string; size?: number }
  parts?: MessagePart[]
}

/** One mailbox, through an access token. `fresh()` gives a new one; a 401 is tried once more with it. */
export function gmail(fetch: typeof globalThis.fetch, access: { current(): Promise<string>; fresh(): Promise<string> }) {
  const call = async <T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
    const send = async (accessToken: string) =>
      fetch(`${GMAIL}/${path}`, {
        method: init.method ?? 'GET',
        headers: { authorization: `Bearer ${accessToken}`, ...(init.body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(TIMEOUT),
      })
    let res = await send(await access.current())
    if (res.status === 401) res = await send(await access.fresh())
    if (res.status === 401) throw new Rejected('Gmail no longer accepts this connection.')
    // Only the status and our own path go in an error, so no message text reaches a log (OPS-12).
    const what = path.split(/[/?]/)[0]
    if (!res.ok) throw new GmailError(`Gmail answered ${res.status} to ${init.method ?? 'GET'} ${what}.`, res.status)
    try {
      const body: T = await res.json()
      return body
    } catch {
      throw new SafeError(`Gmail sent an answer that is not JSON (status ${res.status}).`)
    }
  }

  /** One page of the ids a search finds, and the token of the next page if there is one. */
  const page = async (q: string, pageToken?: string, maxResults = 500, labelIds: string[] = []): Promise<{ ids: string[]; next?: string }> => {
    const found = await call<{ messages?: { id: string }[]; nextPageToken?: string }>(`messages?${new URLSearchParams([['q', q], ['maxResults', String(maxResults)], ...labelIds.map((id) => ['labelIds', id]), ...(pageToken ? [['pageToken', pageToken]] : [])])}`)
    return { ids: (found.messages ?? []).map((m) => m.id), next: found.nextPageToken }
  }

  return {
    profile: () => call<{ emailAddress: string }>('profile'),
    labels: () => call<{ labels?: { id: string; name: string }[] }>('labels'),
    createLabel: (name: string) => call<{ id: string; name: string }>('labels', { method: 'POST', body: { name, labelListVisibility: 'labelShow', messageListVisibility: 'show' } }),
    page,
    /** The ids of every message the search finds, page after page; with `labelIds`, only messages carrying them all. */
    async search(q: string, labelIds: string[] = []): Promise<string[]> {
      const ids: string[] = []
      let pageToken: string | undefined
      do {
        const found = await page(q, pageToken, 500, labelIds)
        ids.push(...found.ids)
        pageToken = found.next
      } while (pageToken)
      return ids
    },
    /** A message's labels and its From and Message-ID headers, without its body. */
    // Authentication-Results too, so who sent it is known before its body is read (ADR 0013, review finding 8).
    metadata: (id: string) => call<Message>(`messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Message-ID&metadataHeaders=Authentication-Results`),
    /**
     * Only a message's From and Subject headers and when Gmail received it: no body, snippet or labels, as the `fields`
     * mask asks Gmail to send nothing else (discovery, CAP-26; Gmail's partial responses).
     */
    headers: (id: string) =>
      call<{ payload?: { headers?: { name: string; value: string }[] }; internalDate?: string }>(
        `messages/${encodeURIComponent(id)}?${new URLSearchParams([['format', 'metadata'], ['metadataHeaders', 'From'], ['metadataHeaders', 'Subject'], ['fields', 'payload(headers),internalDate']])}`,
      ),
    message: (id: string) => call<Message>(`messages/${encodeURIComponent(id)}?format=full`),
    /** An attachment's bytes, by the id its part gives. */
    attachment: async (id: string, attachmentId: string) =>
      Buffer.from((await call<{ data?: string }>(`messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`)).data ?? '', 'base64url'),
    label: (id: string, labelId: string) => call<unknown>(`messages/${encodeURIComponent(id)}/modify`, { method: 'POST', body: { addLabelIds: [labelId] } }),
  }
}

/** A header's value, by name in any case. */
export const header = (part: MessagePart | undefined, name: string) => part?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value

/** The first part of this MIME type, depth first, decoded. */
export function textOf(part: MessagePart | undefined, mimeType: string): string | undefined {
  if (!part) return undefined
  if (part.mimeType === mimeType && part.body?.data !== undefined) return Buffer.from(part.body.data, 'base64url').toString('utf8')
  for (const child of part.parts ?? []) {
    const found = textOf(child, mimeType)
    if (found !== undefined) return found
  }
  return undefined
}

/**
 * Every attached file of a message, depth first: its name, its declared type, its size, and either the id to fetch it by
 * or its bytes, base64url, when Gmail sends them in the part itself (MessagePartBody; review finding 11).
 */
export function attachmentsOf(part: MessagePart | undefined): ({ name: string; type: string; size: number } & ({ id: string } | { data: string }))[] {
  if (!part) return []
  const file = { name: part.filename ?? '', type: part.mimeType ?? '', size: part.body?.size ?? 0 }
  const own = !part.filename ? [] : part.body?.attachmentId ? [{ ...file, id: part.body.attachmentId }] : part.body?.data !== undefined ? [{ ...file, data: part.body.data }] : []
  return [...own, ...(part.parts ?? []).flatMap(attachmentsOf)]
}
