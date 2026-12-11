import { expo } from '@better-auth/expo'
import { passkey } from '@better-auth/passkey'
import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { twoFactor } from 'better-auth/plugins'
import { createHash, randomBytes } from 'node:crypto'
import { newId } from '../db/id.ts'
import { CLIENT_ADDRESS } from '../proxy.ts'
import type { Db } from '../db/open.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'

export const MIN_PASSWORD_LENGTH = 12 // HH-7
const MAX_FAILED_SIGN_INS = 5 // HH-11
const LOCKED_MS = 15 * 60_000
const RESET = 'reset-password:'

/** How a reset link is stored: a digest, so a leaked database holds no working link. The prefix stays, so a Member's old links can be found. */
export const storedResetIdentifier = (identifier: string) => RESET + createHash('sha256').update(identifier).digest('base64url')

/** Sign-in and sessions, built on better-auth (ADR 0004). */
/** `baseURL` is PUBLIC_URL; left out, better-auth takes the origin from each request. */
export async function createAuth(db: Db, secrets: Secrets, now: () => number = Date.now, baseURL?: string) {
  // The key that signs session cookies. Kept encrypted, so a leaked database cannot forge a session (ADR 0007).
  let secret = await secrets.get('auth-secret', ALMIRAH)
  if (!secret) {
    secret = randomBytes(32).toString('hex')
    await secrets.set('auth-secret', ALMIRAH, secret)
  }

  // HH-11: failed sign-ins in a row, by the email typed. Counting emails with no Member too keeps the refusal from saying who has an account.
  // shortcut: kept in memory, so a restart forgets them and they are not shared between processes; move to a table if the server ever runs as more than one.
  const failed = new Map<string, { count: number; last: number }>()
  const typedEmail = (body: unknown) => (typeof body === 'object' && body !== null && 'email' in body ? String(body.email) : '').trim().toLowerCase()
  // One sign-in at a time for each email typed (see `handler` below), so a check and the count it leads to are never
  // interleaved with another attempt's, whatever order the answers would otherwise come back in.
  const queues = new Map<string, Promise<unknown>>()

  const instance = betterAuth({
    baseURL,
    appName: 'Almirah', // the name an authenticator app shows beside the code
    database: { db, type: 'sqlite' },
    secret,
    user: {
      modelName: 'member',
      additionalFields: {
        personId: { type: 'string', input: false },
        role: { type: 'string', input: false },
      },
    },
    // Renamed: in Almirah an Account is something with a balance.
    account: { modelName: 'credential' },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      // Members come from setup and invites only, so nobody can sign themselves up.
      disableSignUp: true,
      // HH-12: a reset is for a password that is lost, so every device signs in again, and the Member is not left locked out.
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => void failed.delete(user.email.toLowerCase()),
    },
    // HH-9: one long-lived session per device, renewed while the device keeps being used.
    session: { expiresIn: 365 * 24 * 60 * 60 },
    // OPS-7: the client's address as `proxyHeaders` decided it, never a header a client could set itself.
    // Session cookies are Secure exactly when PUBLIC_URL is https: a browser drops a Secure cookie on a plain-HTTP home
    // network address, so without PUBLIC_URL, or with an http one, they are not (OPS-6, #64 review finding 5).
    advanced: { database: { generateId: () => newId() }, ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS] }, useSecureCookies: baseURL?.startsWith('https:') ?? false },
    verification: { storeIdentifier: { default: 'plain', overrides: { [RESET]: { hash: async (id) => storedResetIdentifier(id) } } } },
    // HH-27: a Member who left is given no session, however they came by a way to sign in.
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const member = await db.selectFrom('member').select('left_at').where('id', '=', session.userId).executeTakeFirst()
            return member && !member.left_at ? undefined : false
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-in/email') return
        for (const [key, entry] of failed) if (now() - entry.last >= LOCKED_MS) failed.delete(key)
        if ((failed.get(typedEmail(ctx.body))?.count ?? 0) >= MAX_FAILED_SIGN_INS) {
          throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many wrong passwords. Sign-in for this email is refused for 15 minutes.' })
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-in/email') return
        const email = typedEmail(ctx.body)
        const returned = ctx.context.returned
        if (!(returned instanceof APIError)) return void failed.delete(email)
        if (returned.statusCode === 401) failed.set(email, { count: (failed.get(email)?.count ?? 0) + 1, last: now() })
      }),
    },
    plugins: [
      // The iOS app keeps its session in the Keychain and sends the origin below.
      expo(),
      // HH-8. The password stays: TOTP is asked for after it, and a passkey is another way in beside it.
      twoFactor({ twoFactorTable: 'totp' }),
      passkey({ rpName: 'Almirah' }),
    ],
    trustedOrigins: ['almirah://'],
    // HH-8: a TOTP secret is shown once, when it is turned on. Reading it back would let anyone with the password copy the authenticator.
    disabledPaths: ['/two-factor/get-totp-uri'],
  })

  const ownHandler = instance.handler
  /** better-auth's handler, with password sign-ins for the same email run one after another (HH-11). Mount this one. */
  const handler = async (request: Request): Promise<Response> => {
    if (request.method !== 'POST' || !new URL(request.url).pathname.endsWith('/sign-in/email')) return ownHandler(request)
    const email = typedEmail(await request.clone().json().catch(() => null))
    const turn = (queues.get(email) ?? Promise.resolve()).then(() => ownHandler(request))
    const done: Promise<unknown> = turn.catch(() => undefined).finally(() => {
      if (queues.get(email) === done) queues.delete(email)
    })
    queues.set(email, done)
    return turn
  }
  return Object.assign(instance, { handler })
}

export type Auth = Awaited<ReturnType<typeof createAuth>>
