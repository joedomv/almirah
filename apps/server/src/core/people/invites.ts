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
import { Refusal } from './routes.ts'

const LIFETIME_MS = 24 * 60 * 60_000 // HH-14
const NOT_VALID = 'This invite is no longer valid. Ask for a new one.'

const hashOf = (token: string) => createHash('sha256').update(token).digest('hex')

/**
 * Invites (HH-14 to HH-16, HH-20). An invite chooses the role, and may be bound to a Dependent, who then keeps their
 * Person. `publicUrl`, when set, is where invite links point, whatever address the inviting device sent (OPS-6).
 */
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
              const invite = await trx.updateTable('invite').set({ used_at: iso() }).where('id', 'in', open(token)).returning(['role', 'person_id', 'guardians']).executeTakeFirst()
              if (!invite) return false
              const listed: unknown = JSON.parse(invite.guardians)
              const guardians = Array.isArray(listed) ? listed.filter((id): id is string => typeof id === 'string') : []
              // Read here, with the write, so a change since the invite was made cannot slip in between (HH-18, HH-20).
              if (invite.person_id) {
                const bound = await trx.selectFrom('person').leftJoin('member', 'member.personId', 'person.id').select(['person.name', 'member.id']).where('person.id', '=', invite.person_id).executeTakeFirstOrThrow()
                if (bound.id) throw new Refusal(409, `${bound.name} already has a login. Ask for a new invite if you need one.`)
              }
              const full = guardians.length ? await trx.selectFrom('member').select('id').where('personId', 'in', guardians).where('role', '=', 'full').where('left_at', 'is', null).execute() : []
              if (full.length !== guardians.length) throw new Refusal(409, 'A Guardian this invite names is no longer a Full Member. Ask for a new invite.')
              const personId = await (await prepareMember(auth, { ...member, at: iso(), role: invite.role, personId: invite.person_id }))(trx)
              // Guardianship ends when a person becomes a Full Member (HH-20); a Limited Member gets the Guardians the invite names.
              if (invite.role === 'full') await trx.deleteFrom('guardian').where('person_id', '=', personId).execute()
              for (const guardian of guardians) {
                await trx.insertInto('guardian').values({ id: newId(), person_id: personId, guardian_id: guardian }).onConflict((c) => c.doNothing()).execute()
              }
              return true
            })
            if (!used) return c.json({ error: NOT_VALID }, 403)
          } catch (e) {
            if (e instanceof Refusal) return c.json({ error: e.message }, e.status)
            if (!(e instanceof SQLite.SqliteError && e.code === 'SQLITE_CONSTRAINT_UNIQUE')) throw e
            return c.json({ error: 'A Member already signs in with that email.' }, 409)
          }
          return c.json({ ok: true }, 201)
        },
      )
      .use(fullMember)
      .post(
        '/',
        validator('json', (body: { server?: unknown; role?: unknown; guardians?: unknown; personId?: unknown }, c) => {
          // The address the inviting device reaches the server on: behind a proxy the server cannot know it.
          const server = typeof body?.server === 'string' ? URL.parse(body.server) : null
          if (server?.protocol !== 'https:' && server?.protocol !== 'http:') return c.json({ error: 'Send {"server": "https://…"}.' }, 400)
          const role = body.role === 'full' || body.role === 'limited' ? body.role : null
          if (!role) return c.json({ error: 'Choose the role the person joins as: "full" or "limited".' }, 400)
          const guardians = body.guardians ?? []
          if (!Array.isArray(guardians) || !guardians.every((id) => typeof id === 'string')) return c.json({ error: 'Send the Guardians as a list of Persons.' }, 400)
          if (role === 'full' && guardians.length) return c.json({ error: 'A Full Member has no Guardians.' }, 400)
          const personId = body.personId ?? null
          if (personId !== null && typeof personId !== 'string') return c.json({ error: 'Set personId to a Dependent, or leave it out.' }, 400)
          return { server: server.origin, role, guardians: [...new Set(guardians)], personId }
        }),
        async (c) => {
          const { guardians, personId } = c.req.valid('json')
          const full = guardians.length ? await db.selectFrom('member').select('id').where('personId', 'in', guardians).where('role', '=', 'full').where('left_at', 'is', null).execute() : []
          if (full.length !== guardians.length) return c.json({ error: 'Every Guardian must be a Full Member.' }, 400)
          if (personId !== null) {
            const dependent = await db.selectFrom('person').leftJoin('member', 'member.personId', 'person.id').select('member.id').where('person.id', '=', personId).executeTakeFirst()
            if (!dependent || dependent.id !== null) return c.json({ error: 'An invite can be bound only to a Dependent, who has no login yet.' }, 400)
          }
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
          await db.insertInto('invite').values({ id, token_hash: hashOf(token), created_by: session!.user.id, expires_at: expiresAt, role: c.req.valid('json').role === 'limited' ? 'limited' : 'full', person_id: personId, guardians: JSON.stringify(guardians) }).execute()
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
