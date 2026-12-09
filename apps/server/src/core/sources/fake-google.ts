// For tests only: a fake of Google's OAuth token endpoint and the parts of the Gmail API the Almirah calls, as `fetch`.
// Shapes follow Google's reference pages (users.messages list/get/modify, users.labels list/create, users.getProfile,
// OAuth 2.0 for web server apps, Gmail's "handle errors" page). The search language is the subset the Almirah sends:
// `{a b}` (any of), `-x` (not), `from:`, `label:` and `after:` (epoch seconds).

interface Message {
  id: string
  threadId: string
  labelIds: string[]
  internalDate: string
  payload: unknown
  from: string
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
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const base64url = (text: string) => Buffer.from(text, 'utf8').toString('base64url')
// Gmail writes a nested label such as "Almirah/Skip" as `label:almirah-skip` in a search.
const searchName = (label: string) => label.toLowerCase().replace(/[/ ]/g, '-')

export function createFakeGoogle({ clientId = 'made-up-client.apps.googleusercontent.example', clientSecret = 'made-up-client-secret' } = {}) {
  const mailboxes = new Map<string, Mailbox>()
  const codes = new Map<string, string>() // authorization code -> address
  const refreshTokens = new Map<string, string>() // refresh token -> address
  const accessTokens = new Map<string, string>() // access token -> address
  /** Every request made, as `METHOD path?query`. Acceptance 2 reads it. */
  const calls: string[] = []
  let issued = 0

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
      const address = grant === 'authorization_code' ? codes.get(form.get('code') ?? '') : grant === 'refresh_token' ? refreshTokens.get(form.get('refresh_token') ?? '') : undefined
      if (!address) return json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400)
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

    if (path === 'profile') return json({ emailAddress: address, messagesTotal: box.messages.length, threadsTotal: box.messages.length, historyId: '1001' })
    if (path === 'labels' && request.method === 'GET') return json({ labels: box.labels.map((l) => ({ ...l, messageListVisibility: 'show', labelListVisibility: 'labelShow' })) })
    if (path === 'labels' && request.method === 'POST') {
      const { name }: { name: string } = await request.json()
      if (box.labels.some((l) => l.name === name)) return json({ error: { code: 409, message: 'Label name exists or conflicts' } }, 409)
      return json({ id: labelId(box, name), name, type: 'user', messageListVisibility: 'show', labelListVisibility: 'labelShow' })
    }
    if (path === 'messages' && request.method === 'GET') {
      const found = box.messages.filter((m) => matches(box, m, url.searchParams.get('q') ?? ''))
      const max = Number(url.searchParams.get('maxResults') ?? 100)
      const from = Number(url.searchParams.get('pageToken') ?? 0)
      const page = found.slice(from, from + max).map(({ id, threadId }) => ({ id, threadId }))
      const more = from + max < found.length
      // Like the real API, an empty result has no `messages` field.
      return json({ ...(page.length ? { messages: page } : {}), ...(more ? { nextPageToken: String(from + max) } : {}), resultSizeEstimate: found.length })
    }
    const [, id, action] = /^messages\/([^/]+)(\/modify)?$/.exec(path) ?? []
    const message = box.messages.find((m) => m.id === id)
    if (id && !message) return json({ error: { code: 404, message: 'Requested entity was not found.' } }, 404)
    if (message && !action && request.method === 'GET') {
      const { from: _from, ...resource } = message
      return json({ ...resource, snippet: '', historyId: '1001', sizeEstimate: 1024 })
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
    /** What Google does when the person agrees on its consent screen: a code to send to the redirect URI. */
    consent(address: string) {
      const code = `made-up-code-${++issued}`
      codes.set(code, address)
      mailbox(address)
      return code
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
      const headers = [
        { name: 'From', value: `Made-up Sender <${delivery.from}>` },
        { name: 'To', value: address },
        { name: 'Subject', value: delivery.subject },
        { name: 'Date', value: new Date(delivery.date).toUTCString() },
        { name: 'Message-ID', value: delivery.messageId ?? `<${id}@mail.example.test>` },
      ]
      const parts = [
        ...(delivery.text === undefined ? [] : [{ partId: '0', mimeType: 'text/plain', filename: '', headers: [], body: { size: delivery.text.length, data: base64url(delivery.text) } }]),
        ...(delivery.html === undefined ? [] : [{ partId: '1', mimeType: 'text/html', filename: '', headers: [], body: { size: delivery.html.length, data: base64url(delivery.html) } }]),
      ]
      box.messages.push({
        id,
        threadId: id,
        labelIds: ['INBOX', ...(delivery.labels ?? []).map((name) => labelId(box, name))],
        internalDate: String(delivery.date),
        payload: { partId: '', mimeType: 'multipart/alternative', filename: '', headers, body: { size: 0 }, parts },
        from: delivery.from,
      })
      return id
    },
    /** The label names on a message. */
    labelsOf(address: string, id: string): string[] {
      const box = mailbox(address)
      return (box.messages.find((m) => m.id === id)?.labelIds ?? []).map((l) => box.labels.find((label) => label.id === l)?.name ?? l)
    },
    /** The ids of the messages whose content was fetched (users.messages.get). */
    fetched(): string[] {
      return calls.flatMap((call) => /^GET gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages\/([^/?]+)/.exec(call)?.slice(1) ?? [])
    },
  }
}

export type FakeGoogle = ReturnType<typeof createFakeGoogle>
