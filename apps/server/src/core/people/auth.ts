import { expo } from '@better-auth/expo'
import { betterAuth } from 'better-auth'
import { randomBytes } from 'node:crypto'
import { newId } from '../db/id.ts'
import type { Db } from '../db/open.ts'
import { ALMIRAH, type Secrets } from '../secrets/secrets.ts'

export const MIN_PASSWORD_LENGTH = 12 // HH-7

/** Sign-in and sessions, built on better-auth (ADR 0004). */
export async function createAuth(db: Db, secrets: Secrets) {
  // The key that signs session cookies. Kept encrypted, so a leaked database cannot forge a session (ADR 0007).
  let secret = await secrets.get('auth-secret', ALMIRAH)
  if (!secret) {
    secret = randomBytes(32).toString('hex')
    await secrets.set('auth-secret', ALMIRAH, secret)
  }
  return betterAuth({
    database: { db, type: 'sqlite' },
    secret,
    user: {
      modelName: 'member',
      additionalFields: {
        personId: { type: 'string', input: false },
        role: { type: 'string', input: false },
      },
    },
    // Members come from setup and invites only, so nobody can sign themselves up.
    emailAndPassword: { enabled: true, minPasswordLength: MIN_PASSWORD_LENGTH, disableSignUp: true },
    // HH-9: one long-lived session per device, renewed while the device keeps being used.
    session: { expiresIn: 365 * 24 * 60 * 60 },
    advanced: { database: { generateId: () => newId() } },
    // The iOS app keeps its session in the Keychain and sends this origin.
    plugins: [expo()],
    trustedOrigins: ['almirah://'],
  })
}

export type Auth = Awaited<ReturnType<typeof createAuth>>
