// For tests only: a fake of Google's OAuth token endpoint and the parts of the Gmail API the Almirah calls, as `fetch`.
// Shapes follow Google's reference pages (users.messages list/get/modify, users.labels list/create, users.getProfile,
// OAuth 2.0 for web server apps, Gmail's "handle errors" page). The search language is the subset the Almirah sends:
// `{a b}` (any of), `-x` (not), `from:`, `label:`, `after:` and `before:` (epoch seconds).

interface Message {
  id: string
  threadId: string
  labelIds: string[]
  internalDate: string
  payload: { headers: { name: string; value: string }[] } & Record<string, unknown>
  from: string
  /** Attachment bytes, base64url, by attachment id. */
  attachments: Map<string, string>
}

interface Mailbox {
  address: string
  messages: Message[]
  labels: { id: string; name: string; type: 'system' | 'user' }[]
}

/** What a test delivers into a mailbox. */
export interface Delivery {
  from: string
  subject: string
  /** The text/plain body. Left out, the message has no text part. */
  text?: string
  html?: string
  /** The RFC 822 Message-ID header. Left out, a new one is made. */
  messageId?: string
  /** Label names, such as `Almirah/Skip`. */
  labels?: string[]
  /** Epoch milliseconds. */
  date: number
  /** The From headers as sent, in place of the one made from `from`: to test a forged or ambiguous one. */
  fromHeaders?: string[]
  /**
   * The Authentication-Results headers, topmost first. Left out, Gmail's own for a genuine message: DKIM and DMARC passing
   * for the From domain (ADR 0013). `[]` for none.
   */
  authentication?: string[]
  /**
   * Files attached, each fetched apart from the message (users.messages.attachments.get); with `inline`, its bytes are in
   * the part itself (`body.data`), as Gmail may send a small one (MessagePartBody).
   */
  attachments?: { name: string; type: string; bytes: Uint8Array; inline?: boolean }[]
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const base64url = (text: string) => Buffer.from(text, 'utf8').toString('base64url')
// Gmail writes a nested label such as "Almirah/Skip" as `label:almirah-skip` in a search.
const searchName = (label: string) => label.toLowerCase().replace(/[/ ]/g, '-')

/** What `intercept` is shown of each Gmail call. */
export interface Call {
  method: string
  /** The path after `/gmail/v1/users/me/`, such as `messages/fake1`, or `token` and `profile`. */
  path: string
  /** For messages.get: `full` or `metadata`. */
  format?: string
  /** The mailbox it is for, when known. */
  address?: string
  /** The query string, with its `?`, or ''. */
  query?: string
}

/** A partial response (Gmail's `fields`, such as `payload(headers),internalDate`): only the fields named. */
function partial(value: Record<string, unknown>, fields: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [, name = '', inner] of fields.matchAll(/([A-Za-z]+)(?:\(([^()]*)\))?/g)) {
    const field = value[name]
    if (field === undefined) continue
    out[name] = inner && typeof field === 'object' && field !== null ? partial(Object.fromEntries(Object.entries(field)), inner) : field
  }
  return out
}

// Google takes only redirect URIs registered for the client, matched exactly (OAuth 2.0 for web server apps).
const REGISTERED = ['http://localhost/api/sources/gmail/callback', 'https://almirah.example.test/api/sources/gmail/callback']

export function createFakeGoogle({ clientId = 'made-up-client.apps.googleusercontent.example', clientSecret = 'made-up-client-secret', redirectUris = [...REGISTERED] } = {}) {
  const mailboxes = new Map<string, Mailbox>()
  const codes = new Map<string, { address: string; redirectUri: string }>() // authorization code -> who agreed, and where it was sent
  const refreshTokens = new Map<string, string>() // refresh token -> address
  const accessTokens = new Map<string, string>() // access token -> address
  /** Every request made, as `METHOD path?query`. Acceptance 2 reads it. */
  const calls: string[] = []
  /** Every Gmail call, with the mailbox it was for. */
  const byMailbox: Call[] = []
  let issued = 0
  // Extra ids a mailbox's search returns whatever the query: Gmail's search is not to be trusted alone (CAP-10).
  const alsoFound = new Map<string, string[]>()
  /** Runs before each call is answered. It may change the mailbox, or return an answer to send instead. */
  let intercept: (call: Call) => Response | undefined | Promise<Response | undefined> = () => undefined

  const mailbox = (address: string) => {
    let box = mailboxes.get(address)
    if (!box) {
      box = { address, messages: [], labels: ['INBOX', 'UNREAD'].map((id) => ({ id, name: id, type: 'system' as const })) }
      mailboxes.set(address, box)
    }
    return box
  }

  const labelId = (box: Mailbox, name: string) => {
    let label = box.labels.find((l) => l.name === name)
    if (!label) {
      label = { id: `Label_${box.labels.length}`, name, type: 'user' }
      box.labels.push(label)
    }
    return label.id
  }

  const matches = (box: Mailbox, message: Message, query: string): boolean => {
    const term = (t: string): boolean => {
      if (t.startsWith('-')) return !term(t.slice(1))
      const [op, value = ''] = t.split(/:(.*)/s)
      if (op === 'from') return value.includes('@') ? message.from === value : message.from.endsWith(`@${value}`) || message.from.endsWith(`.${value}`)
      if (op === 'label') return message.labelIds.some((id) => searchName(box.labels.find((l) => l.id === id)?.name ?? '') === value)
      if (op === 'after') return Number(message.internalDate) > Number(value) * 1000
      if (op === 'before') return Number(message.internalDate) < Number(value) * 1000
      throw new Error(`The fake Gmail does not know the search term "${t}"`)
    }
    // Clauses are separated by spaces outside braces; a braced clause matches when any term in it does.
    const clauses = query.match(/\{[^}]*\}|\S+/g) ?? []
    return clauses.every((clause) => (clause.startsWith('{') ? clause.slice(1, -1).trim().split(/\s+/).some(term) : term(clause)))
  }

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    calls.push(`${request.method} ${url.host}${url.pathname}${url.search}`)

    if (url.host === 'oauth2.googleapis.com' && url.pathname === '/token') {
      const form = new URLSearchParams(await request.text())
      if (form.get('client_id') !== clientId || form.get('client_secret') !== clientSecret) return json({ error: 'invalid_client', error_description: 'Unauthorized' }, 401)
      const grant = form.get('grant_type')
      const code = codes.get(form.get('code') ?? '')
      if (grant === 'authorization_code' && code && code.redirectUri !== form.get('redirect_uri')) return json({ error: 'redirect_uri_mismatch', error_description: 'Bad Request' }, 400)
      const address = grant === 'authorization_code' ? code?.address : grant === 'refresh_token' ? refreshTokens.get(form.get('refresh_token') ?? '') : undefined
      if (!address) return json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400)
      const replaced = await intercept({ method: 'POST', path: 'token', address })
      if (replaced) return replaced
      const access_token = `made-up-access-${++issued}`
      accessTokens.set(access_token, address)
      const common = { access_token, expires_in: 3599, scope: 'https://www.googleapis.com/auth/gmail.modify', token_type: 'Bearer' }
      if (grant === 'refresh_token') return json(common)
      codes.delete(form.get('code') ?? '')
      const refresh_token = `made-up-refresh-${issued}`
      refreshTokens.set(refresh_token, address)
      return json({ ...common, refresh_token })
    }

    const address = accessTokens.get(request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '')
    if (url.host !== 'gmail.googleapis.com' || !url.pathname.startsWith('/gmail/v1/users/me/')) return json({ error: { code: 404, message: 'Not Found' } }, 404)
    if (!address) {
      return json({ error: { errors: [{ domain: 'global', reason: 'authError', message: 'Invalid Credentials', locationType: 'header', location: 'Authorization' }], code: 401, message: 'Invalid Credentials' } }, 401)
    }
    const box = mailbox(address)
    const path = url.pathname.slice('/gmail/v1/users/me/'.length)
    const call = { method: request.method, path, format: url.searchParams.get('format') ?? undefined, address, query: url.search }
    byMailbox.push(call)
    const replaced = await intercept(call)
    if (replaced) return replaced

    if (path === 'profile') return json({ emailAddress: address, messagesTotal: box.messages.length, threadsTotal: box.messages.length, historyId: '1001' })
    if (path === 'labels' && request.method === 'GET') return json({ labels: box.labels.map((l) => ({ ...l, messageListVisibility: 'show', labelListVisibility: 'labelShow' })) })
    if (path === 'labels' && request.method === 'POST') {
      const { name }: { name: string } = await request.json()
      if (box.labels.some((l) => l.name === name)) return json({ error: { code: 409, message: 'Label name exists or conflicts' } }, 409)
      return json({ id: labelId(box, name), name, type: 'user', messageListVisibility: 'show', labelListVisibility: 'labelShow' })
    }
    if (path === 'messages' && request.method === 'GET') {
      // `labelIds`: messages carrying every one of them.
      const labelIds = url.searchParams.getAll('labelIds')
      const found = [
        ...box.messages.filter((m) => matches(box, m, url.searchParams.get('q') ?? '') && labelIds.every((l) => m.labelIds.includes(l))),
        ...(alsoFound.get(address) ?? []).flatMap((extra) => box.messages.filter((m) => m.id === extra)),
      ].filter((m, i, all) => all.indexOf(m) === i)
      const max = Number(url.searchParams.get('maxResults') ?? 100)
      const from = Number(url.searchParams.get('pageToken') ?? 0)
      const page = found.slice(from, from + max).map(({ id, threadId }) => ({ id, threadId }))
      const more = from + max < found.length
      // Like the real API, an empty result has no `messages` field.
      return json({ ...(page.length ? { messages: page } : {}), ...(more ? { nextPageToken: String(from + max) } : {}), resultSizeEstimate: found.length })
    }
    const [, of, attachmentId] = /^messages\/([^/]+)\/attachments\/([^/]+)$/.exec(path) ?? []
    if (of && attachmentId && request.method === 'GET') {
      const data = box.messages.find((m) => m.id === of)?.attachments.get(attachmentId)
      if (data === undefined) return json({ error: { code: 404, message: 'Requested entity was not found.' } }, 404)
      return json({ size: Buffer.from(data, 'base64url').length, data })
    }
    const [, id, action] = /^messages\/([^/]+)(\/modify)?$/.exec(path) ?? []
    const message = box.messages.find((m) => m.id === id)
    if (id && !message) return json({ error: { code: 404, message: 'Requested entity was not found.' } }, 404)
    if (message && !action && request.method === 'GET') {
      const { from: _from, payload, ...resource } = message
      // format=metadata: the headers asked for, no body (users.messages.get, Format).
      const wanted = url.searchParams.getAll('metadataHeaders').map((h) => h.toLowerCase())
      const metadata = (part: { headers: { name: string; value: string }[] }) => ({ mimeType: 'multipart/alternative', headers: part.headers.filter((h) => wanted.includes(h.name.toLowerCase())) })
      const shown = url.searchParams.get('format') === 'metadata' ? metadata(payload) : payload
      const answer = { ...resource, payload: shown, snippet: 'A made-up snippet', historyId: '1001', sizeEstimate: 1024 }
      const fields = url.searchParams.get('fields')
      return json(fields ? partial(answer, fields) : answer)
    }
    if (message && action && request.method === 'POST') {
      const { addLabelIds = [], removeLabelIds = [] }: { addLabelIds?: string[]; removeLabelIds?: string[] } = await request.json()
      message.labelIds = [...new Set([...message.labelIds, ...addLabelIds])].filter((l) => !removeLabelIds.includes(l))
      return json({ id: message.id, threadId: message.threadId, labelIds: message.labelIds })
    }
    return json({ error: { code: 404, message: 'Not Found' } }, 404)
  }

  return {
    clientId,
    clientSecret,
    fetch,
    calls,
    /**
     * What Google does when a person agrees on the consent screen at `consentUrl` as `address`: a code for the redirect URI
     * it names, which must be one registered for the client. Throws as Google refuses an unregistered one.
     */
    consent(address: string, consentUrl: string) {
      const redirectUri = new URL(consentUrl).searchParams.get('redirect_uri') ?? ''
      if (!redirectUris.includes(redirectUri)) throw new Error(`Google: redirect_uri_mismatch for ${redirectUri}`)
      const code = `made-up-code-${++issued}`
      codes.set(code, { address, redirectUri })
      mailbox(address)
      return code
    },
    /** Registers one more redirect URI for the client, as a self-hoster does in Google Cloud. */
    register(redirectUri: string) {
      redirectUris.push(redirectUri)
    },
    /** Makes `address`'s search also return message `id`, whatever was asked. */
    alsoFind(address: string, id: string) {
      alsoFound.set(address, [...(alsoFound.get(address) ?? []), id])
    },
    /** Sets what runs before each call is answered; see `Call`. */
    intercept(run: typeof intercept) {
      intercept = run
    },
    /** Adds a label, by name, to a message. */
    label(address: string, id: string, name: string) {
      const box = mailbox(address)
      const message = box.messages.find((m) => m.id === id)
      if (message) message.labelIds.push(labelId(box, name))
    },
    /** The person removes the Almirah's access in their Google account: every token stops working. */
    revoke(address: string) {
      for (const map of [refreshTokens, accessTokens]) for (const [token, owner] of map) if (owner === address) map.delete(token)
    },
    /** Puts a message in a mailbox. Returns its Gmail id. */
    deliver(address: string, delivery: Delivery): string {
      const box = mailbox(address)
      // Real ids are hex; a long digit run would trip the repo's secrets scan.
      const id = `fake${box.messages.length + 1}`
      const domain = delivery.from.split('@').at(-1) ?? ''
      const genuine = `mx.google.com;\r\n       dkim=pass header.i=@${domain} header.s=made-up header.b=MadeUp;\r\n       spf=pass smtp.mailfrom=${domain};\r\n       dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=${domain}`
      const headers = [
        ...(delivery.authentication ?? [genuine]).map((value) => ({ name: 'Authentication-Results', value })),
        ...(delivery.fromHeaders ?? [`Made-up Sender <${delivery.from}>`]).map((value) => ({ name: 'From', value })),
        { name: 'To', value: address },
        { name: 'Subject', value: delivery.subject },
        { name: 'Date', value: new Date(delivery.date).toUTCString() },
        { name: 'Message-ID', value: delivery.messageId ?? `<${id}@mail.example.test>` },
      ]
      const parts: object[] = [
        ...(delivery.text === undefined ? [] : [{ partId: '0', mimeType: 'text/plain', filename: '', headers: [], body: { size: delivery.text.length, data: base64url(delivery.text) } }]),
        ...(delivery.html === undefined ? [] : [{ partId: '1', mimeType: 'text/html', filename: '', headers: [], body: { size: delivery.html.length, data: base64url(delivery.html) } }]),
      ]
      // Like Gmail, an attachment's part names it and gives an id to fetch it by, never its bytes.
      const attachments = new Map((delivery.attachments ?? []).map((file, i) => [`made-up-attachment-${i}`, Buffer.from(file.bytes).toString('base64url')]))
      for (const [i, file] of (delivery.attachments ?? []).entries()) {
        const body = file.inline ? { size: file.bytes.length, data: Buffer.from(file.bytes).toString('base64url') } : { size: file.bytes.length, attachmentId: `made-up-attachment-${i}` }
        parts.push({ partId: String(2 + i), mimeType: file.type, filename: file.name, headers: [], body })
      }
      box.messages.push({
        id,
        threadId: id,
        labelIds: ['INBOX', ...(delivery.labels ?? []).map((name) => labelId(box, name))],
        internalDate: String(delivery.date),
        payload: { partId: '', mimeType: attachments.size ? 'multipart/mixed' : 'multipart/alternative', filename: '', headers, body: { size: 0 }, parts },
        from: delivery.from,
        attachments,
      })
      return id
    },
    /** The Gmail calls made for one mailbox, each as `METHOD path?query`. */
    callsOf(address: string): string[] {
      return byMailbox.filter((call) => call.address === address).map((call) => `${call.method} ${call.path}${call.query ?? ''}`)
    },
    /** The label names on a message. */
    labelsOf(address: string, id: string): string[] {
      const box = mailbox(address)
      return (box.messages.find((m) => m.id === id)?.labelIds ?? []).map((l) => box.labels.find((label) => label.id === l)?.name ?? l)
    },
    /** The ids of the messages whose body was downloaded (users.messages.get with format=full). */
    fetched(): string[] {
      return calls.flatMap((call) => /^GET gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages\/([^/?]+)\?format=full/.exec(call)?.slice(1) ?? [])
    },
  }
}

export type FakeGoogle = ReturnType<typeof createFakeGoogle>
