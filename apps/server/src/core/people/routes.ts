import { Hono, type Context } from 'hono'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Database } from '../db/open.ts'
import type { Declaration, Writer } from '../visibility/visibility.ts'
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
    example: { name: 'Made-up Person', email: 'made-up@example.test', emailVerified: 1, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', role: 'limited' },
  },
  // Seen with the Person who has the Guardian, so a Limited Member sees who their own Guardians are (HH-19).
  // The privacy suite fills `guardian_id` with a Full Member's Person.
  guardian: { inherits: 'person', via: 'person_id', example: {} },
}

/** Who is signed in on this device, and the Almirah they belong to. */
export function meRoutes(core: Core, auth: Auth, demo: () => Promise<boolean>) {
  return new Hono<SignedIn<PeopleTables>>().get('/', core.signedIn<PeopleTables>(), async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    // The Almirah's record is seen by Full Members only (HH-21, acceptance 11), so a Limited Member gets empty strings here.
    const almirah = await c.var.scoped.selectFrom('almirah').select(['name', 'home_currency']).executeTakeFirst()
    const { name, email, role, personId, twoFactorEnabled } = session!.user
    const rows = await c.var.scoped.selectFrom('guardian').select('guardian_id').where('person_id', '=', personId).execute()
    // HH-19: a Limited Member is told who their Guardians are, though they cannot see those Persons. The names come
    // from the sign-in table through better-auth, the one thing about another Person a Limited Member is given.
    const guardians = rows.length
      ? await (await auth.$context).adapter.findMany<{ name: string }>({ model: 'user', where: [{ field: 'personId', operator: 'in', value: rows.map((row) => row.guardian_id) }], sortBy: { field: 'name', direction: 'asc' } })
      : []
    return c.json(
      {
        member: { name, email, role, personId, totp: twoFactorEnabled === true, guardians: guardians.map((guardian) => guardian.name) },
        almirah: { name: almirah?.name ?? '', homeCurrency: almirah?.home_currency ?? '' },
        // Every Member, Limited ones too, is told the Almirah is a demo (review finding 1).
        demo: await demo(),
      },
      200,
    )
  })
}

/** The fields of a JSON object that was sent, or null when it is not one. */
const fieldsOf = (body: unknown): Record<string, unknown> | null => (typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...body } : null)

/** What may be changed on a Person (HH-17). Nothing else is held on one. */
export interface PersonEdit {
  name?: string
  /** YYYY-MM-DD. */
  dateOfBirth?: string | null
  /** Within the family, such as "daughter". */
  relationship?: string | null
}

/** What a Full Member sends to add a Dependent (HH-18). */
export interface DependentInput extends PersonEdit {
  name: string
  /** Persons who are Full Members. At least one. */
  guardians: string[]
}

/** Checks the fields of a Person that were sent. Returns what is wrong, as a string. */
function checkedEdit(sent: Record<string, unknown>): string | PersonEdit {
  const edit: PersonEdit = {}
  if (sent.name !== undefined) {
    if (typeof sent.name !== 'string' || !sent.name.trim()) return 'Give the Person a name.'
    edit.name = sent.name.trim()
  }
  if (sent.dateOfBirth !== undefined) {
    if (sent.dateOfBirth !== null && (typeof sent.dateOfBirth !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(sent.dateOfBirth))) return 'Give the date of birth as YYYY-MM-DD.'
    edit.dateOfBirth = sent.dateOfBirth
  }
  if (sent.relationship !== undefined) {
    if (sent.relationship !== null && typeof sent.relationship !== 'string') return 'The relationship must be text.'
    edit.relationship = sent.relationship?.trim() || null
  }
  return edit
}

/** A list of Persons that was sent, without repeats, or null when it is not one. */
const personList = (value: unknown): string[] | null => (Array.isArray(value) && value.every((id) => typeof id === 'string') ? [...new Set(value)] : null)

const columnsOf = ({ name, dateOfBirth, relationship }: PersonEdit) => ({ name, date_of_birth: dateOfBirth, relationship })

/**
 * A refusal decided inside a transaction: thrown, so nothing the transaction wrote is kept, then answered with its status.
 * Every check that guards a write is read inside the write's transaction (HH-13, HH-18 to HH-20): SQLite runs one
 * transaction at a time, so no other change can land between the check and the write.
 */
export class Refusal extends Error {
  readonly status: 400 | 403 | 404 | 409
  constructor(status: 400 | 403 | 404 | 409, message: string) {
    super(message)
    this.status = status
  }
}

/** Runs `work`, answering a `Refusal` it throws with its status and message. */
async function refusing<C extends Context>(c: C, work: () => Promise<Response>): Promise<Response> {
  try {
    return await work()
  } catch (e) {
    if (e instanceof Refusal) return c.json({ error: e.message }, e.status)
    throw e
  }
}

/** Who a Person is to this Viewer: undefined when they cannot see them; `role` is null for a Dependent. */
const personOf = (read: Writer<PeopleTables>, id: string) =>
  read.selectFrom('person').leftJoin('member', 'member.personId', 'person.id').select(['person.id', 'member.id as memberId', 'member.role']).where('person.id', '=', id).executeTakeFirst()

/** Refuses unless every one of `guardians` is a Full Member who has not left (HH-18). */
async function mustBeFull(read: Writer<PeopleTables>, guardians: readonly string[]) {
  if (guardians.length === 0) return
  const full = await read.selectFrom('member').select('personId').where('personId', 'in', guardians).where('role', '=', 'full').where('left_at', 'is', null).execute()
  if (full.length !== guardians.length) throw new Refusal(400, 'Every Guardian must be a Full Member.')
}

/** Makes `guardians` exactly the Guardians of `personId`. */
async function setGuardians(write: Writer<PeopleTables>, personId: string, guardians: readonly string[]) {
  const rows = await write.selectFrom('guardian').select(['id', 'guardian_id']).where('person_id', '=', personId).execute()
  for (const row of rows) if (!guardians.includes(row.guardian_id)) await write.delete('guardian', row.id)
  for (const guardian of guardians) {
    if (!rows.some((row) => row.guardian_id === guardian)) await write.insert('guardian', { id: newId(), person_id: personId, guardian_id: guardian })
  }
}

/**
 * Refuses when this Full Member cannot stop being one: there is always a Full Member (HH-13), and a Dependent always
 * has a Guardian (HH-19). Then ends the Guardianships they hold, since only a Full Member is a Guardian.
 * Called inside the transaction that lowers their role or makes them leave.
 */
export async function stopBeingFull(write: Writer<PeopleTables>, personId: string) {
  const full = await write.selectFrom('member').select('id').where('role', '=', 'full').where('left_at', 'is', null).execute()
  if (full.length <= 1) throw new Refusal(409, 'There must always be a Full Member, and you are the last one.')
  const wards = write.selectFrom('guardian').select('person_id').where('guardian_id', '=', personId)
  const sole = await write
    .selectFrom('guardian')
    .leftJoin('member', 'member.personId', 'guardian.person_id')
    .select('guardian.person_id')
    .where('guardian.person_id', 'in', wards)
    .where('member.id', 'is', null)
    .groupBy('guardian.person_id')
    .having((eb) => eb.fn.countAll(), '=', 1)
    .executeTakeFirst()
  if (sole) throw new Refusal(409, 'You are the only Guardian of a Dependent. Name another Guardian first.')
  for (const row of await write.selectFrom('guardian').select('id').where('guardian_id', '=', personId).execute()) await write.delete('guardian', row.id)
}

/** The People this Viewer can see, and changes to them (HH-17 to HH-19). Every change is a Full Member's (HH-29). */
export function peopleRoutes(core: Core) {
  return new Hono<SignedIn<PeopleTables>>()
    .get('/', core.signedIn<PeopleTables>(), async (c) => {
      const people = await c.var.scoped
        .selectFrom('person')
        .leftJoin('member', 'member.personId', 'person.id')
        .select(['person.id', 'person.name', 'person.date_of_birth as dateOfBirth', 'person.relationship', 'member.email', 'member.role', 'member.left_at'])
        .orderBy('person.id')
        .execute()
      const guardians = await c.var.scoped.selectFrom('guardian').select(['person_id', 'guardian_id']).orderBy('guardian_id').execute()
      // A Limited Member is told their Guardians' names by /api/me, never the ids of Persons they cannot see (HH-19).
      const guardiansOf = (id: string) => (c.var.viewer.role === 'full' ? guardians.filter((row) => row.person_id === id).map((row) => row.guardian_id) : [])
      return c.json({ people: people.map(({ left_at, ...person }) => ({ ...person, left: Boolean(left_at), guardians: guardiansOf(person.id) })) }, 200)
    })
    // HH-18: a Dependent, with at least one Guardian.
    .post(
      '/',
      core.signedIn<PeopleTables>('full'),
      validator('json', (body: unknown, c) => {
        const sent = fieldsOf(body)
        const edit = sent ? checkedEdit(sent) : 'Send the Dependent as a JSON object.'
        if (typeof edit === 'string') return c.json({ error: edit }, 400)
        const guardians = personList(sent?.guardians)
        if (!edit.name) return c.json({ error: 'Give the Dependent a name.' }, 400)
        if (!guardians?.length) return c.json({ error: 'A Dependent needs at least one Guardian.' }, 400)
        return { ...edit, name: edit.name, guardians }
      }),
      (c) =>
        refusing(c, async () => {
          const { guardians, ...person } = c.req.valid('json')
          const id = newId()
          await c.var.scoped.transaction(async (write) => {
            await mustBeFull(write, guardians)
            await write.insert('person', { id, ...columnsOf(person), name: person.name })
            await setGuardians(write, id, guardians)
          })
          return c.json({ id }, 201)
        }),
    )
    .patch(
      '/:id',
      core.signedIn<PeopleTables>('full'),
      validator('json', (body: unknown, c) => {
        const sent = fieldsOf(body)
        const edit = sent ? checkedEdit(sent) : 'Send the changes as a JSON object.'
        return typeof edit === 'string' ? c.json({ error: edit }, 400) : edit
      }),
      async (c) => {
        const changed = await c.var.scoped.update('person', c.req.param('id'), columnsOf(c.req.valid('json')))
        return changed ? c.json({ ok: true }, 200) : c.json({ error: 'There is no such Person.' }, 404)
      },
    )
    // HH-19: a Dependent always has a Guardian; a Limited Member may have some; a Full Member has none (HH-20).
    .put(
      '/:id/guardians',
      core.signedIn<PeopleTables>('full'),
      validator('json', (body: unknown, c) => {
        const guardians = personList(fieldsOf(body)?.guardians)
        return guardians ? { guardians } : c.json({ error: 'Send {"guardians": [Persons]}.' }, 400)
      }),
      (c) =>
        refusing(c, async () => {
          const { guardians } = c.req.valid('json')
          await c.var.scoped.transaction(async (write) => {
            const person = await personOf(write, c.req.param('id'))
            if (!person) throw new Refusal(404, 'There is no such Person.')
            if (person.role === 'full') throw new Refusal(400, 'A Full Member has no Guardians.')
            if (person.role === null && guardians.length === 0) throw new Refusal(400, 'A Dependent needs at least one Guardian.')
            await mustBeFull(write, guardians)
            await setGuardians(write, person.id, guardians)
          })
          return c.json({ guardians }, 200)
        }),
    )
}

/** A Member's role (HH-31). `:id` is the Member's Person. Leaving is in `leave.ts`. */
export function membersRoutes(core: Core) {
  return new Hono<SignedIn<PeopleTables>>().patch(
    '/:id/role',
    core.signedIn<PeopleTables>('full'),
    validator('json', (body: unknown, c) => {
      const role = fieldsOf(body)?.role
      return role === 'full' || role === 'limited' ? { role } : c.json({ error: 'Send {"role": "full"} or {"role": "limited"}.' }, 400)
    }),
    (c) =>
      refusing(c, async () => {
        const { viewer } = c.var
        const role = c.req.valid('json').role === 'full' ? 'full' : 'limited'
        await c.var.scoped.transaction(async (write) => {
          const member = await personOf(write, c.req.param('id'))
          if (!member?.memberId) throw new Refusal(404, 'There is no such Member.')
          if (member.role === role) return
          if (role === 'full') await setGuardians(write, member.id, []) // HH-20: guardianship ends
          else {
            if (member.id !== viewer.personId) throw new Refusal(403, "Only a Full Member can lower their own role, never another's.")
            await stopBeingFull(write, member.id)
          }
          await write.update('member', member.memberId, { role })
        })
        return c.json({ role }, 200)
      }),
  )
}
