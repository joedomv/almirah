import SQLite from 'better-sqlite3'
import { createHash, randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { validator } from 'hono/validator'
import QRCode from 'qrcode'
import { newId } from '../db/id.ts'
import type { Db } from '../db/open.ts'
import { MIN_PASSWORD_LENGTH, type Auth } from './auth.ts'
import { prepareMember } from './create-member.ts'
import { anyone, requireFullMember } from './roles.ts'

const LIFETIME_MS = 24 * 60 * 60_000 // HH-14
const NOT_VALID = 'This invite is no longer valid. Ask for a new one.'

const hashOf = (token: string) => createHash('sha256').update(token).digest('hex')

/**
 * Invites (HH-14 to HH-16).
 * shortcut: every invite makes a Full Member; the role, Guardians and an invite bound to a Dependent arrive with #38.
 */
/** `publicUrl`, when set, is where invite links point, whatever address the inviting device sent (OPS-6). */
export function invitesRoutes({ db, auth, publicUrl, now }: { db: Db; auth: Auth; publicUrl?: string; now: () => number }) {
  const fullMember = requireFullMember(auth)
  const iso = () => new Date(now()).toISOString()
  const open = (token: unknown) =>
    db
      .selectFrom('invite')
      .select('id')
      .where('token_hash', '=', hashOf(typeof token === 'string' ? token : ''))
      .where('used_at', 'is', null)
      .where('expires_at', '>', iso())

  return (
    new Hono()
      // HH-15: the one invite route with no session, because the person accepting has no login yet.
      .post(
        '/accept',
        anyone,
        validator('json', (body: Record<string, unknown>, c) => {
          const name = typeof body?.name === 'string' ? body.name.trim() : ''
          const email = typeof body?.email === 'string' ? body.email.trim() : ''
          const password = typeof body?.password === 'string' ? body.password : ''
          if (!name) return c.json({ error: 'Give your name.' }, 400)
          if (!/^[^@\s]+@[^@\s]+$/.test(email)) return c.json({ error: 'Enter an email address. You will sign in with it.' }, 400)
          if (password.length < MIN_PASSWORD_LENGTH || password.length > 128) {
            return c.json({ error: `The password must be at least ${MIN_PASSWORD_LENGTH} characters.` }, 400)
          }
          return { token: body.token, name, email, password }
        }),
        async (c) => {
          const { token, ...member } = c.req.valid('json')
          // Checked before the slow password hash, so a wrong token costs the server nothing.
          if (!(await open(token).executeTakeFirst())) return c.json({ error: NOT_VALID }, 403)
          try {
            const used = await db.transaction().execute(async (trx) => {
              // Marking it used and making the Member succeed or fail together, so an invite works once.
              const invite = await trx.updateTable('invite').set({ used_at: iso() }).where('id', 'in', open(token)).returning(['role']).executeTakeFirst()
              if (!invite) return false
              await (await prepareMember(auth, { ...member, at: iso(), role: invite.role }))(trx)
              return true
            })
            if (!used) return c.json({ error: NOT_VALID }, 403)
          } catch (e) {
            if (!(e instanceof SQLite.SqliteError && e.code === 'SQLITE_CONSTRAINT_UNIQUE')) throw e
            return c.json({ error: 'A Member already signs in with that email.' }, 409)
          }
          return c.json({ ok: true }, 201)
        },
      )
      .use(fullMember)
      .post(
        '/',
        validator('json', (body: { server?: unknown; role?: unknown }, c) => {
          // The address the inviting device reaches the server on: behind a proxy the server cannot know it.
          const server = typeof body?.server === 'string' ? URL.parse(body.server) : null
          if (server?.protocol !== 'https:' && server?.protocol !== 'http:') return c.json({ error: 'Send {"server": "https://…"}.' }, 400)
          const role = body.role === 'full' || body.role === 'limited' ? body.role : null
          if (!role) return c.json({ error: 'Choose the role the person joins as: "full" or "limited".' }, 400)
          return { server: server.origin, role }
        }),
        async (c) => {
          const session = await auth.api.getSession({ headers: c.req.raw.headers })
          const { public_key } = await db.selectFrom('almirah').select('public_key').executeTakeFirstOrThrow()
          const token = randomBytes(16).toString('hex') // 128 bits
          const id = newId()
          const expiresAt = new Date(now() + LIFETIME_MS).toISOString()
          const link = new URL('/invite', publicUrl ?? c.req.valid('json').server)
          link.searchParams.set('token', token)
          link.searchParams.set('key', public_key)
          // Made before the invite is saved, so a failure here leaves no invite that was never handed over.
          const qr = await QRCode.toDataURL(link.href, { margin: 2 })
          await db.insertInto('invite').values({ id, token_hash: hashOf(token), created_by: session!.user.id, expires_at: expiresAt, role: c.req.valid('json').role === 'limited' ? 'limited' : 'full', person_id: null, guardians: '[]' }).execute()
          // The token leaves the server here and never again.
          return c.json({ id, link: link.href, qr, expiresAt }, 201)
        },
      )
      // The invites that can still be used.
      .get('/', async (c) => {
        const invites = await db
          .selectFrom('invite')
          .select(['id', 'expires_at as expiresAt'])
          .where('used_at', 'is', null)
          .where('expires_at', '>', iso())
          .orderBy('id')
          .execute()
        return c.json({ invites })
      })
      // HH-16
      .delete('/:id', async (c) => {
        const { numDeletedRows } = await db.deleteFrom('invite').where('id', '=', c.req.param('id')).where('used_at', 'is', null).executeTakeFirst()
        return numDeletedRows === 0n ? c.json({ error: 'There is no unused invite with that id.' }, 404) : c.body(null, 204)
      })
  )
}
