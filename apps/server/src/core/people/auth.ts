import { expo } from '@better-auth/expo'
import { passkey } from '@better-auth/passkey'
import { betterAuth } from 'better-auth'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { twoFactor } from 'better-auth/plugins'
import { createHash, randomBytes } from 'node:crypto'
import { newId } from '../db/id.ts'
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
  const typedEmail = (body: unknown) => (typeof body === 'object' && body !== null && 'email' in body ? String(body.email) : '').toLowerCase()

  return betterAuth({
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
    advanced: { database: { generateId: () => newId() } },
    verification: { storeIdentifier: { default: 'plain', overrides: { [RESET]: { hash: async (id) => storedResetIdentifier(id) } } } },
    hooks: {
      // Each attempt counts as a failure before the password is checked, with no await between the check and the count,
      // so attempts sent all at once cannot all slip in under the limit. The answer then forgives it, or not.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-in/email') return
        const email = typedEmail(ctx.body)
        for (const [key, entry] of failed) if (now() - entry.last >= LOCKED_MS) failed.delete(key)
        const count = failed.get(email)?.count ?? 0
        if (count >= MAX_FAILED_SIGN_INS) {
          throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many wrong passwords. Sign-in for this email is refused for 15 minutes.' })
        }
        failed.set(email, { count: count + 1, last: now() })
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-in/email') return
        const email = typedEmail(ctx.body)
        const returned = ctx.context.returned
        if (!(returned instanceof APIError)) return void failed.delete(email)
        const entry = failed.get(email)
        // Refused for another reason (a malformed request, or the lockout itself): not a wrong password.
        if (entry && returned.statusCode !== 401 && returned.statusCode !== 429) entry.count--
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
}

export type Auth = Awaited<ReturnType<typeof createAuth>>
