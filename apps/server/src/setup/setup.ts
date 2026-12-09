import { anyone } from '../core/people/roles.ts'
import { createHash, generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { html, raw } from 'hono/html'
import QRCode from 'qrcode'
import { page } from '../core/page.ts'
import type { Db } from '../core/db/open.ts'
import { MIN_PASSWORD_LENGTH, type Auth } from '../core/people/auth.ts'
import { prepareMember } from '../core/people/create-member.ts'
import { ALMIRAH, type Secrets } from '../core/secrets/secrets.ts'

const WINDOW_MS = 30 * 60_000 // HH-4
const PAIRING_MS = 5 * 60_000 // HH-3
const LOCKOUT = { failures: 5, ms: 15 * 60_000 } // HH-2
/** The example value in `.env.example`. Setup stays shut until the operator changes it. */
const PLACEHOLDER = 'change-this-before-first-start'

type Body = Record<string, unknown>

export interface SetupOptions {
  db: Db
  auth: Auth
  secrets: Secrets
  /** The setup password from `.env` (HH-2). Left out, the server makes a code and logs it. */
  setupPassword?: string
  /** PUBLIC_URL's origin: the QR code carries it, since behind an HTTPS proxy the request itself may say http (OPS-6). */
  publicUrl?: string
  log: (line: string) => void
  now: () => number
}

/**
 * First run (ADR 0004): the server-rendered `/setup` page, open until the first Member exists.
 * The setup password unlocks a page with a QR code, which carries a pairing token that creates the Almirah once.
 */
export async function createSetup({ db, auth, secrets, setupPassword, publicUrl, log, now }: SetupOptions) {
  const memberExists = async () => (await db.selectFrom('member').select('id').limit(1).executeTakeFirst()) !== undefined
  const routes = new Hono()
  // HH-5: with a Member already there, /setup is a 404, answered here so the web app's catch-all never serves it.
  if (await memberExists()) return routes.all('/setup', anyone, (c) => c.notFound())

  const startedAt = now()
  const keys = generateKeyPairSync('ed25519')
  const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
  const weak = setupPassword !== undefined && (setupPassword === PLACEHOLDER || setupPassword.length < MIN_PASSWORD_LENGTH)
  const password = setupPassword ?? randomBytes(16).toString('hex') // HH-2: 128 bits
  if (weak) log(`Setup is shut: SETUP_PASSWORD in .env is still the example or under ${MIN_PASSWORD_LENGTH} characters. Change it, then restart.`)
  else if (setupPassword) log('Open /setup within 30 minutes and enter the setup password from .env.')
  else log(`Setup password: ${password}  Open /setup within 30 minutes to create your Almirah.`)

  // Digests are always the same length, so any string, of any length or bytes, compares safely.
  const digest = (text: string) => createHash('sha256').update(text).digest()
  const matches = (given: unknown, secret: string) => typeof given === 'string' && timingSafeEqual(digest(given), digest(secret))
  // The one live pairing token. Showing a new QR code replaces it; starting to create the Almirah uses it up.
  let pairing: { token: string; until: number } | null = null
  // True from the moment a pairing token is used until the Almirah exists or creating it failed. No new pairing token
  // is given meanwhile, and only one is ever live, so there is one attempt at a time.
  let creating = false
  const BUSY = 'The Almirah is being created right now. Wait a moment, then reload this page.'
  const failures = { count: 0, lockedUntil: 0 }

  const guard: MiddlewareHandler = async (c, next) => {
    // Setup pages can carry a pairing token: never kept by a browser or a proxy (HH-3).
    c.header('Cache-Control', 'no-store')
    if (await memberExists()) return c.notFound()
    if (weak) return c.html(page('Set up Almirah', html`<p role="alert">Setup is shut until the setup password in .env is changed. See the server logs.</p>`), 503)
    if (now() - startedAt > WINDOW_MS) {
      return c.html(page('Set up Almirah', html`<p role="alert">Setup has closed. Restart the server to open it again for 30 minutes.</p>`), 403)
    }
    return next()
  }
  routes.use('/setup', anyone, guard)

  routes.get('/setup', (c) => c.html(page('Set up Almirah', unlockForm())))

  // Step one: the setup password shows the QR code and the form, with a new pairing token in both (HH-2, HH-3).
  const unlock = async (c: Context, body: Body) => {
    if (creating) return c.html(page('Set up Almirah', html`<p role="alert">${BUSY}</p>`), 409)
    if (now() < failures.lockedUntil) return c.html(page('Set up Almirah', unlockForm('Too many wrong setup passwords. Try again in 15 minutes.')), 429)
    if (!matches(body.setupPassword, password)) {
      if (++failures.count >= LOCKOUT.failures) {
        failures.lockedUntil = now() + LOCKOUT.ms
        failures.count = 0 // a lockout that has ended starts the count again
      }
      return c.html(page('Set up Almirah', unlockForm('That setup password is not right.')), 403)
    }
    failures.count = 0
    pairing = { token: randomBytes(16).toString('hex'), until: now() + PAIRING_MS }
    // In the fragment, which no browser sends and no proxy logs. Only the app reads it, from the QR code.
    const link = new URL('/setup', publicUrl ?? c.req.url)
    link.hash = new URLSearchParams({ token: pairing.token, key: publicKey }).toString()
    const qr = await QRCode.toString(link.href, { type: 'svg', margin: 2 })
    return c.html(
      page('Set up Almirah', html`
        <p>Scan this with the Almirah app on your iPhone within 5 minutes, or fill in the form below.</p>
        <div role="img" aria-label="Setup QR code, for the Almirah app on your iPhone">${raw(qr)}</div>
        ${form({ token: pairing.token })}
      `),
    )
  }

  // Step two: the pairing token creates the Almirah (HH-6).
  const create = async (c: Context, body: Body) => {
    const json = c.req.header('accept')?.includes('application/json')
    const text = (key: string) => {
      const value = body[key]
      return typeof value === 'string' ? value.trim() : ''
    }
    const fail = (status: 400 | 403, error: string) =>
      json ? c.json({ error }, status) : c.html(page('Set up Almirah', status === 400 ? form({ ...body, error }) : unlockForm(error)), status)

    const paired = pairing !== null && now() < pairing.until && matches(body.token, pairing.token)
    if (!paired) return fail(403, 'That pairing code is not right, or has expired. Enter the setup password again for a new one.')
    const [almirahName, name, email, homeCurrency] = [text('almirahName'), text('name'), text('email'), text('homeCurrency') || 'INR']
    const memberPassword = typeof body.password === 'string' ? body.password : ''
    if (!almirahName || !name) return fail(400, 'Give the Almirah a name, and give your own name.')
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) return fail(400, 'Enter an email address. You will sign in with it.')
    if (!/^[A-Z]{3}$/.test(homeCurrency)) return fail(400, 'The Home currency is a three-letter code, such as INR.')
    if (memberPassword.length < MIN_PASSWORD_LENGTH || memberPassword.length > 128) {
      return fail(400, `The password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
    }
    pairing = null // It works once (HH-3).
    creating = true
    try {
      // HH-6: the Almirah and the first Member, who is a Full Member (HH-13). All or nothing.
      const insertMember = await prepareMember(auth, { name, email, password: memberPassword, at: new Date(now()).toISOString(), role: 'full' })
      // The private key is stored encrypted (ADR 0007). Saved first: a retry after a failure just overwrites it.
      await secrets.set('server-private-key', ALMIRAH, keys.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'))
      await db.transaction().execute(async (trx) => {
        await trx.insertInto('almirah').values({ id: 1, name: almirahName, home_currency: homeCurrency, public_key: publicKey }).execute()
        await insertMember(trx)
      })
    } finally {
      creating = false
    }

    // Sign this device in, so the browser lands on Home.
    const signedIn = await auth.api.signInEmail({ body: { email, password: memberPassword }, headers: c.req.raw.headers, asResponse: true })
    for (const cookie of signedIn.headers.getSetCookie()) c.header('set-cookie', cookie, { append: true })
    return json ? c.json({ ok: true }, 201) : c.redirect('/', 303)
  }

  routes.post('/setup', async (c) => {
    const body = await c.req.parseBody()
    return 'setupPassword' in body ? unlock(c, body) : create(c, body)
  })

  return routes
}

function unlockForm(error?: string) {
  return html`
    ${error ? html`<p role="alert"><strong>Not done:</strong> ${error}</p>` : ''}
    <form method="post" action="/setup">
      <label>Setup password, from .env or the server logs <input name="setupPassword" type="password" required autocomplete="off" autocapitalize="none" spellcheck="false" /></label>
      <button>Continue</button>
    </form>
  `
}

function form(v: Record<string, unknown>) {
  const value = (key: string) => {
    const field = v[key]
    return typeof field === 'string' ? field : ''
  }
  return html`
    ${v.error ? html`<p role="alert"><strong>Not done:</strong> ${value('error')}</p>` : ''}
    <form method="post" action="/setup">
      <input type="hidden" name="token" value="${value('token')}" />
      <label>Name of your Almirah <input name="almirahName" value="${value('almirahName')}" required /></label>
      <label>Home currency <input name="homeCurrency" value="${value('homeCurrency') || 'INR'}" required pattern="[A-Z]{3}" maxlength="3" /></label>
      <label>Your name <input name="name" value="${value('name')}" required autocomplete="name" /></label>
      <label>Your email, to sign in with <input name="email" type="email" value="${value('email')}" required autocomplete="username" /></label>
      <label>Password, at least ${MIN_PASSWORD_LENGTH} characters <input name="password" type="password" required minlength="${MIN_PASSWORD_LENGTH}" autocomplete="new-password" /></label>
      <button>Create the Almirah</button>
    </form>
  `
}
