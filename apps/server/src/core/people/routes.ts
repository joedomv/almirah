import { Hono } from 'hono'
import type { Core, SignedIn } from '../core.ts'
import type { Database } from '../db/open.ts'
import type { Declaration } from '../visibility/visibility.ts'
import type { Auth } from './auth.ts'

type PeopleTables = Pick<Database, 'almirah' | 'person' | 'member' | 'guardian'>

/**
 * How the core's own records are seen (HH-24). A Person's record belongs to that Person and is never Private.
 * The sign-in tables (`session`, `credential`, `verification`, `totp`, `passkey`), `invite`, `secret` and `meta`
 * are left undeclared on purpose: nothing reads them through `scoped(viewer)`.
 */
export const peopleTables: Record<string, Declaration> = {
  almirah: { owner: null },
  person: { owner: 'id', example: { name: 'Made-up Person' } },
  member: {
    inherits: 'person',
    via: 'personId',
    example: { name: 'Made-up Person', email: 'made-up@example.test', emailVerified: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', role: 'full' },
  },
  // Seen with the Person who has the Guardian, so a Limited Member sees who their own Guardians are (HH-19).
  // The privacy suite fills `guardian_id` with a Full Member's Person.
  guardian: { inherits: 'person', via: 'person_id', example: {} },
}

/** Who is signed in on this device, and the Almirah they belong to. */
export function meRoutes(core: Core, auth: Auth) {
  return new Hono<SignedIn<PeopleTables>>().get('/', core.signedIn<PeopleTables>(), async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    // shortcut: the Almirah's record is seen by Full Members only (HH-21), so a Limited Member gets no name here until #38 decides what they see.
    const almirah = await c.var.scoped.selectFrom('almirah').select(['name', 'home_currency']).executeTakeFirst()
    const { name, email, role, personId, twoFactorEnabled } = session!.user
    return c.json(
      { member: { name, email, role, personId, totp: twoFactorEnabled === true }, almirah: { name: almirah?.name ?? '', homeCurrency: almirah?.home_currency ?? '' } },
      200,
    )
  })
}

/** The People this Viewer can see. */
export function peopleRoutes(core: Core) {
  return new Hono<SignedIn<PeopleTables>>().get('/', core.signedIn<PeopleTables>(), async (c) => {
    const people = await c.var.scoped
      .selectFrom('person')
      .leftJoin('member', 'member.personId', 'person.id')
      .select(['person.id', 'person.name', 'member.email', 'member.role'])
      .orderBy('person.id')
      .execute()
    return c.json({ people }, 200)
  })
}
