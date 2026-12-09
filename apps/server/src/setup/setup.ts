import { generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { BlockList, isIPv6 } from 'node:net'
import { Hono } from 'hono'
import { html, raw } from 'hono/html'
import QRCode from 'qrcode'
import { newId } from '../core/db/id.ts'
import type { Db } from '../core/db/open.ts'
import { MIN_PASSWORD_LENGTH, type Auth } from '../core/people/auth.ts'
import { ALMIRAH, type Secrets } from '../core/secrets/secrets.ts'

const WINDOW_MS = 30 * 60_000 // HH-4

// HH-3: loopback, private and tailnet addresses.
const local = new BlockList()
local.addSubnet('127.0.0.0', 8)
local.addSubnet('10.0.0.0', 8)
local.addSubnet('172.16.0.0', 12)
local.addSubnet('192.168.0.0', 16)
local.addSubnet('100.64.0.0', 10)
local.addAddress('::1', 'ipv6')
local.addSubnet('fc00::', 7, 'ipv6')
local.addSubnet('fe80::', 10, 'ipv6')

const proxyHeader = /^(forwarded|x-forwarded-.*|x-real-ip|cf-connecting-ip|true-client-ip|via|tailscale-.*)$/i

interface Env {
  Bindings: { incoming?: { socket?: { remoteAddress?: string } } }
}

export interface SetupOptions {
  db: Db
  auth: Auth
  secrets: Secrets
  log: (line: string) => void
  now: () => number
}

/** First run (ADR 0004): the server-rendered `/setup` page, open until the first Member exists. */
export async function createSetup({ db, auth, secrets, log, now }: SetupOptions) {
  const memberExists = async () => (await db.selectFrom('member').select('id').limit(1).executeTakeFirst()) !== undefined
  const routes = new Hono<Env>()
  // HH-5: with a Member already there, nothing is registered and /setup is a 404.
  if (await memberExists()) return routes

  const startedAt = now()
  const token = randomBytes(16).toString('hex') // HH-2: 128 bits
  const keys = generateKeyPairSync('ed25519')
  const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
  log(`Setup code: ${token}  Open /setup within 30 minutes to create your Almirah.`)

  const tokenMatches = (given: unknown) =>
    typeof given === 'string' && given.length === token.length && timingSafeEqual(Buffer.from(given), Buffer.from(token))
  let creating = false

  routes.use('/setup', async (c, next) => {
    if (await memberExists()) return c.notFound()
    if (now() - startedAt > WINDOW_MS) {
      return c.html(page(html`<p role="alert">Setup has closed. Restart the server to open it again for 30 minutes.</p>`), 403)
    }
    return next()
  })

  routes.get('/setup', async (c) => {
    const address = c.env?.incoming?.socket?.remoteAddress
    const direct = ![...c.req.raw.headers.keys()].some((name) => proxyHeader.test(name))
    if (direct && address && local.check(address, isIPv6(address) ? 'ipv6' : 'ipv4')) {
      const link = new URL('/setup', c.req.url)
      link.searchParams.set('token', token)
      link.searchParams.set('key', publicKey)
      const qr = await QRCode.toString(link.href, { type: 'svg', margin: 2 })
      return c.html(
        page(html`
          <p>Scan this with the Almirah app on your iPhone, or fill in the form below.</p>
          <a href="${link.href}" aria-label="Setup QR code. It opens this page with the setup code filled in.">${raw(qr)}</a>
          ${form({ token })}
        `),
      )
    }
    return c.html(page(form({ token: c.req.query('token') })))
  })

  routes.post('/setup', async (c) => {
    const json = c.req.header('accept')?.includes('application/json')
    const body = (await c.req.parseBody()) as Record<string, unknown>
    const text = (key: string) => (typeof body[key] === 'string' ? body[key].trim() : '')
    const fail = (status: 400 | 403 | 409, error: string) =>
      json ? c.json({ error }, status) : c.html(page(form({ ...body, error })), status)

    if (!tokenMatches(body.token)) return fail(403, 'That setup code is not right. Copy it from the server logs.')
    const [almirahName, name, email, homeCurrency] = [text('almirahName'), text('name'), text('email'), text('homeCurrency') || 'INR']
    const password = typeof body.password === 'string' ? body.password : ''
    if (!almirahName || !name) return fail(400, 'Give the Almirah a name, and give your own name.')
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) return fail(400, 'Enter an email address. You will sign in with it.')
    if (!/^[A-Z]{3}$/.test(homeCurrency)) return fail(400, 'The Home currency is a three-letter code, such as INR.')
    if (password.length < MIN_PASSWORD_LENGTH || password.length > 128) {
      return fail(400, `The password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
    }
    if (creating) return fail(409, 'Setup is already being completed.')
    creating = true
    try {
      // HH-6: the Almirah and the first Member, who is a Full Member (HH-13). All or nothing.
      const ctx = await auth.$context
      const hash = await ctx.password.hash(password)
      const personId = newId()
      const memberId = newId()
      const at = new Date(now()).toISOString()
      // The private key is stored encrypted (ADR 0007). Saved first: a retry after a failure just overwrites it.
      await secrets.set('server-private-key', ALMIRAH, keys.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'))
      await db.transaction().execute(async (trx) => {
        await trx
          .insertInto('almirah')
          .values({
            id: 1,
            name: almirahName,
            home_currency: homeCurrency,
            public_key: publicKey,
          })
          .execute()
        await trx.insertInto('person').values({ id: personId, name }).execute()
        await trx
          .insertInto('member')
          .values({ id: memberId, name, email: email.toLowerCase(), emailVerified: 1, createdAt: at, updatedAt: at, personId, role: 'full' })
          .execute()
        await trx
          .insertInto('account')
          .values({ id: newId(), accountId: memberId, providerId: 'credential', userId: memberId, password: hash, createdAt: at, updatedAt: at })
          .execute()
      })
    } finally {
      creating = false
    }

    // Sign this device in, so the browser lands on Home.
    const signedIn = await auth.api.signInEmail({ body: { email, password }, headers: c.req.raw.headers, asResponse: true })
    for (const cookie of signedIn.headers.getSetCookie()) c.header('set-cookie', cookie, { append: true })
    return json ? c.json({ ok: true }, 201) : c.redirect('/', 303)
  })

  return routes
}

function form(v: Record<string, unknown>) {
  const value = (key: string) => (typeof v[key] === 'string' ? v[key] : '')
  return html`
    ${v.error ? html`<p role="alert"><strong>Not done:</strong> ${value('error')}</p>` : ''}
    <form method="post" action="/setup">
      <label>Setup code, from the server logs <input name="token" value="${value('token')}" required autocomplete="off" autocapitalize="none" spellcheck="false" /></label>
      <label>Name of your Almirah <input name="almirahName" value="${value('almirahName')}" required /></label>
      <label>Home currency <input name="homeCurrency" value="${value('homeCurrency') || 'INR'}" required pattern="[A-Z]{3}" maxlength="3" /></label>
      <label>Your name <input name="name" value="${value('name')}" required autocomplete="name" /></label>
      <label>Your email, to sign in with <input name="email" type="email" value="${value('email')}" required autocomplete="username" /></label>
      <label>Password, at least ${MIN_PASSWORD_LENGTH} characters <input name="password" type="password" required minlength="${MIN_PASSWORD_LENGTH}" autocomplete="new-password" /></label>
      <button>Create the Almirah</button>
    </form>
  `
}

// Sizes are in rem, so the page follows the reader's text size (APP-23).
function page(body: unknown) {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="referrer" content="no-referrer" />
        <title>Set up Almirah</title>
        <style>
          body { font: 1rem/1.5 system-ui, sans-serif; max-width: 30rem; margin: 2rem auto; padding: 0 1rem; color-scheme: light dark; }
          label { display: block; margin: 1rem 0; }
          input { display: block; width: 100%; box-sizing: border-box; font: inherit; padding: 0.5rem; }
          button { font: inherit; padding: 0.5rem 1rem; }
          svg { display: block; max-width: 16rem; background: #fff; }
        </style>
      </head>
      <body>
        <main>
          <h1>Set up Almirah</h1>
          ${body}
        </main>
      </body>
    </html>`
}
