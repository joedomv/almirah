import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Database } from '../db/open.ts'
import type { Declaration, Scoped } from '../visibility/visibility.ts'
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

/** The fields of a JSON object that was sent, or null when it is not one. */
const fieldsOf = (body: unknown): Record<string, unknown> | null => (typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...body } : null)

/** What a Full Member sends to add a Dependent (HH-17, HH-18). */
export interface DependentInput {
  name: string
  dateOfBirth: string | null
  relationship: string | null
  /** Persons who are Full Members. At least one. */
  guardians: string[]
}

/** Checks a Person's details (HH-17). Returns what is wrong, as a string. */
function checkedDependent(body: unknown): string | DependentInput {
  const sent = fieldsOf(body)
  if (!sent) return 'Send the Dependent as a JSON object.'
  const name = typeof sent.name === 'string' ? sent.name.trim() : ''
  if (!name) return 'Give the Dependent a name.'
  const { dateOfBirth = null, relationship = null, guardians } = sent
  if (dateOfBirth !== null && (typeof dateOfBirth !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(dateOfBirth))) return 'Give the date of birth as YYYY-MM-DD.'
  if (relationship !== null && typeof relationship !== 'string') return 'The relationship must be text.'
  if (!Array.isArray(guardians) || !guardians.every((id) => typeof id === 'string')) return 'Send the Guardians as a list of Persons.'
  return { name, dateOfBirth, relationship: relationship?.trim() || null, guardians: [...new Set(guardians)] }
}

/** Null when every one of `guardians` is a Full Member this Viewer can see (HH-18), or what is wrong. */
async function guardiansWrong(scoped: Scoped<PeopleTables>, guardians: readonly string[]): Promise<string | null> {
  if (guardians.length === 0) return null
  const full = await scoped.selectFrom('member').select('personId').where('personId', 'in', guardians).where('role', '=', 'full').where('left_at', 'is', null).execute()
  return full.length === guardians.length ? null : 'Every Guardian must be a Full Member.'
}

/** The People this Viewer can see, and changes to them (HH-17 to HH-19). */
export function peopleRoutes(core: Core) {
  return new Hono<SignedIn<PeopleTables>>()
    .get('/', core.signedIn<PeopleTables>(), async (c) => {
      const people = await c.var.scoped
        .selectFrom('person')
        .leftJoin('member', 'member.personId', 'person.id')
        .select(['person.id', 'person.name', 'person.date_of_birth as dateOfBirth', 'person.relationship', 'member.email', 'member.role'])
        .orderBy('person.id')
        .execute()
      const guardians = await c.var.scoped.selectFrom('guardian').select(['person_id', 'guardian_id']).orderBy('guardian_id').execute()
      const guardiansOf = (id: string) => guardians.filter((row) => row.person_id === id).map((row) => row.guardian_id)
      return c.json({ people: people.map((person) => ({ ...person, guardians: guardiansOf(person.id) })) }, 200)
    })
    // HH-18: a Dependent, with at least one Guardian.
    .post(
      '/',
      core.signedIn<PeopleTables>('full'),
      validator('json', (body: unknown, c) => {
        const dependent = checkedDependent(body)
        return typeof dependent === 'string' ? c.json({ error: dependent }, 400) : dependent
      }),
      async (c) => {
        const { name, dateOfBirth, relationship, guardians } = c.req.valid('json')
        const wrong = guardians.length === 0 ? 'A Dependent needs at least one Guardian.' : await guardiansWrong(c.var.scoped, guardians)
        if (wrong) return c.json({ error: wrong }, 400)
        const id = newId()
        await c.var.scoped.transaction(async (write) => {
          await write.insert('person', { id, name, date_of_birth: dateOfBirth, relationship })
          for (const guardian of guardians) await write.insert('guardian', { id: newId(), person_id: id, guardian_id: guardian })
        })
        return c.json({ id }, 201)
      },
    )
}
