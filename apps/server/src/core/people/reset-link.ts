import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { html } from 'hono/html'
import { validator } from 'hono/validator'
import { newId } from '../db/id.ts'
import type { Db } from '../db/open.ts'
import { page } from '../page.ts'
import { MIN_PASSWORD_LENGTH, storedResetIdentifier, type Auth } from './auth.ts'
import { anyone, requireFullMember } from './roles.ts'

const RESET_LINK_MS = 60 * 60_000

/**
 * HH-12: makes a single-use reset link for the Member who signs in with `email`, and returns its path.
 * Null when there is no such Member. The row is the one better-auth's own reset reads, so it enforces single use and expiry.
 */
export async function createResetLink(db: Db, email: string, now: () => number = Date.now): Promise<string | null> {
  // A Member who left (HH-27) gets no way back in.
  const member = await db.selectFrom('member').select('id').where('email', '=', email.trim().toLowerCase()).where('left_at', 'is', null).executeTakeFirst()
  if (!member) return null
  const token = randomBytes(24).toString('base64url')
  const at = new Date(now()).toISOString()
  await db.transaction().execute(async (trx) => {
    // Only the newest link works.
    await trx.deleteFrom('verification').where('identifier', 'like', 'reset-password:%').where('value', '=', member.id).execute()
    await trx
      .insertInto('verification')
      .values({ id: newId(), identifier: storedResetIdentifier(`reset-password:${token}`), value: member.id, expiresAt: new Date(now() + RESET_LINK_MS).toISOString(), createdAt: at, updatedAt: at })
      .execute()
  })
  return `/reset-password?token=${token}`
}

export function resetRoutes({ db, auth, publicUrl, now }: { db: Db; auth: Auth; publicUrl?: string; now: () => number }) {
  return (
    new Hono()
      // Whoever holds the link can take the account, so making one is a change to what the Almirah shares:
      // every signed-in Member today, Full Members only once roles exist (#38).
      .post(
        '/api/reset-links',
        requireFullMember(auth),
        validator('json', (body: { email?: unknown }, c) => {
          if (typeof body?.email !== 'string') return c.json({ error: 'Send the Member\'s email as {"email": "…"}.' }, 400)
          return { email: body.email }
        }),
        async (c) => {
          const path = await createResetLink(db, c.req.valid('json').email, now)
          if (!path) return c.json({ error: 'No Member signs in with that email.' }, 404)
          return c.json({ link: new URL(path, publicUrl ?? c.req.url).href }, 201)
        },
      )
      // The page the link opens. Server-rendered, like /setup: the Member using it is signed in nowhere.
      .get('/reset-password', anyone, (c) => c.html(page('Choose a new password', form(c.req.query('token') ?? ''))))
      .post('/reset-password', anyone, async (c) => {
        const body = await c.req.parseBody()
        const token = typeof body.token === 'string' ? body.token : ''
        const password = typeof body.password === 'string' ? body.password : ''
        const fail = (error: string) => c.html(page('Choose a new password', form(token, error)), 400)
        if (password.length < MIN_PASSWORD_LENGTH || password.length > 128) return fail(`The password must be at least ${MIN_PASSWORD_LENGTH} characters.`)
        try {
          await auth.api.resetPassword({ body: { newPassword: password, token } })
        } catch {
          return fail('This reset link has been used or has run out. Ask for a new one.')
        }
        return c.html(
          page('Choose a new password', html`<p role="status">Your password is changed, and every device was signed out. <a href="/">Sign in with the new password.</a></p>`),
        )
      })
  )
}

function form(token: string, error?: string) {
  return html`
    ${error ? html`<p role="alert"><strong>Not done:</strong> ${error}</p>` : ''}
    <form method="post" action="/reset-password">
      <input type="hidden" name="token" value="${token}" />
      <label>New password, at least ${MIN_PASSWORD_LENGTH} characters <input name="password" type="password" required minlength="${MIN_PASSWORD_LENGTH}" autocomplete="new-password" /></label>
      <button>Change the password</button>
    </form>
  `
}
