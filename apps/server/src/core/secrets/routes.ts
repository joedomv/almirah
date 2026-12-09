import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Auth } from '../people/auth.ts'
import { requireFullMember } from '../people/require-full-member.ts'
import { ALMIRAH, type Secrets } from './secrets.ts'

/** The secrets a Full Member types into Manage. Every other secret is written by server code only. */
// The Google client is entered by the Google setup guide in Manage → Sources (OPS-36).
export const settableSecrets = ['anthropic-api-key', 'openai-api-key', 'tiingo-api-key', 'google-client-id', 'google-client-secret']

export function secretsRoutes(secrets: Secrets, auth: Auth) {
  return new Hono()
    .use(requireFullMember(auth))
    // OPS-11: the names that are set, never a value.
    // Only the settable ones: the server's own secrets (its private key, the cookie-signing secret) are not Manage's business.
    .get('/', async (c) => c.json({ set: (await secrets.names(ALMIRAH)).filter((name) => settableSecrets.includes(name)) }))
    .put(
      '/:name',
      validator('json', (body: { value?: unknown }, c) => {
        const value = body?.value
        if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
          return c.json({ error: 'Send the secret as {"value": "…"}, up to 4096 characters.' }, 400)
        }
        return { value }
      }),
      async (c) => {
        const name = c.req.param('name')
        if (!settableSecrets.includes(name)) return c.json({ error: 'There is no secret with that name.' }, 404)
        await secrets.set(name, ALMIRAH, c.req.valid('json').value)
        return c.body(null, 204)
      },
    )
}
