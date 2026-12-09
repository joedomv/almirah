import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../core.ts'
import { newId } from '../db/id.ts'
import type { Database } from '../db/open.ts'
import type { Declaration, Scoped, Writer } from '../visibility/visibility.ts'
import type { Auth } from './auth.ts'
import { deleteRecords, privateRecordsOf } from './leave.ts'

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
export function meRoutes(core: Core, auth: Auth) {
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

/** Who a Person is to this Viewer: undefined when they cannot see them; `role` is null for a Dependent. */
const personOf = (scoped: Scoped<PeopleTables>, id: string) =>
  scoped.selectFrom('person').leftJoin('member', 'member.personId', 'person.id').select(['person.id', 'member.id as memberId', 'member.role']).where('person.id', '=', id).executeTakeFirst()

/** Null when every one of `guardians` is a Full Member (HH-18), or what is wrong. */
async function guardiansWrong(scoped: Scoped<PeopleTables>, guardians: readonly string[]): Promise<string | null> {
  if (guardians.length === 0) return null
  const full = await scoped.selectFrom('member').select('personId').where('personId', 'in', guardians).where('role', '=', 'full').where('left_at', 'is', null).execute()
  return full.length === guardians.length ? null : 'Every Guardian must be a Full Member.'
}

/** The Guardian rows of a Person. Read before a transaction opens: SQLite has one connection, which the transaction holds. */
const guardianRows = (scoped: Scoped<PeopleTables>, personId: string) => scoped.selectFrom('guardian').select(['id', 'guardian_id']).where('person_id', '=', personId).execute()

/** Turns `rows`, the Guardians `personId` has, into exactly `guardians`. */
async function setGuardians(write: Writer<PeopleTables>, personId: string, rows: { id: string; guardian_id: string }[], guardians: readonly string[]) {
  for (const row of rows) if (!guardians.includes(row.guardian_id)) await write.delete('guardian', row.id)
  for (const guardian of guardians) {
    if (!rows.some((row) => row.guardian_id === guardian)) await write.insert('guardian', { id: newId(), person_id: personId, guardian_id: guardian })
  }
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
      const guardiansOf = (id: string) => guardians.filter((row) => row.person_id === id).map((row) => row.guardian_id)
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
      async (c) => {
        const { guardians, ...person } = c.req.valid('json')
        const wrong = await guardiansWrong(c.var.scoped, guardians)
        if (wrong) return c.json({ error: wrong }, 400)
        const id = newId()
        await c.var.scoped.transaction(async (write) => {
          await write.insert('person', { id, ...columnsOf(person), name: person.name })
          await setGuardians(write, id, [], guardians)
        })
        return c.json({ id }, 201)
      },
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
      async (c) => {
        const { guardians } = c.req.valid('json')
        const person = await personOf(c.var.scoped, c.req.param('id'))
        if (!person) return c.json({ error: 'There is no such Person.' }, 404)
        if (person.role === 'full') return c.json({ error: 'A Full Member has no Guardians.' }, 400)
        if (person.role === null && guardians.length === 0) return c.json({ error: 'A Dependent needs at least one Guardian.' }, 400)
        const wrong = await guardiansWrong(c.var.scoped, guardians)
        if (wrong) return c.json({ error: wrong }, 400)
        const rows = await guardianRows(c.var.scoped, person.id)
        await c.var.scoped.transaction((write) => setGuardians(write, person.id, rows, guardians))
        return c.json({ guardians }, 200)
      },
    )
}

/** A Member's role (HH-31), and leaving (HH-27, HH-28). `:id` is the Member's Person. */
export function membersRoutes(core: Core, auth: Auth) {
  return new Hono<SignedIn<PeopleTables>>()
    .post('/me/leave', core.signedIn<PeopleTables>(), async (c) => {
      const { scoped, viewer } = c.var
      if (viewer.role === 'full') {
        const refusal = await lastOne(scoped, viewer.personId)
        if (refusal) return c.json({ error: refusal }, 409)
      }
      const records = await privateRecordsOf(core.declared(), scoped, viewer.personId)
      const wards = await scoped.selectFrom('guardian').select('id').where('guardian_id', '=', viewer.personId).execute()
      const { memberId } = (await personOf(scoped, viewer.personId))!
      const leftAt = new Date(core.now()).toISOString()
      await scoped.transaction(async (write) => {
        await deleteRecords(write, records)
        for (const row of wards) await write.delete('guardian', row.id)
        await write.update('member', memberId!, { left_at: leftAt })
      })
      // HH-27: every session ends, and no password, passkey or authenticator is left to sign in with.
      const { adapter } = await auth.$context
      for (const model of ['session', 'account', 'passkey', 'twoFactor']) await adapter.deleteMany({ model, where: [{ field: 'userId', value: memberId! }] })
      // shortcut: the archive is JSON only; Documents join it when they exist (#47).
      return c.json({ leftAt, records }, 200, { 'content-disposition': `attachment; filename="almirah-private-records-${leftAt.slice(0, 10)}.json"` })
    })
    .patch(
    '/:id/role',
    core.signedIn<PeopleTables>('full'),
    validator('json', (body: unknown, c) => {
      const role = fieldsOf(body)?.role
      return role === 'full' || role === 'limited' ? { role } : c.json({ error: 'Send {"role": "full"} or {"role": "limited"}.' }, 400)
    }),
    async (c) => {
      const { scoped, viewer } = c.var
      const { role } = c.req.valid('json')
      const member = await personOf(scoped, c.req.param('id'))
      if (!member?.memberId) return c.json({ error: 'There is no such Member.' }, 404)
      if (member.role === role) return c.json({ role }, 200)
      // The Guardian rows that end: guardianship ends when a person becomes a Full Member (HH-20), and only a Full Member is a Guardian.
      let ending: { id: string }[]
      if (role === 'full') ending = await guardianRows(scoped, member.id)
      else {
        if (member.id !== viewer.personId) return c.json({ error: "Only a Full Member can lower their own role, never another's." }, 403)
        const refusal = await lastOne(scoped, member.id)
        if (refusal) return c.json({ error: refusal }, 409)
        ending = await scoped.selectFrom('guardian').select('id').where('guardian_id', '=', member.id).execute()
      }
      await scoped.transaction(async (write) => {
        for (const row of ending) await write.delete('guardian', row.id)
        await write.update('member', member.memberId!, { role: role === 'full' ? 'full' : 'limited' })
      })
      return c.json({ role }, 200)
    },
  )
}

/**
 * Why this Full Member cannot stop being one, or null: there is always a Full Member (HH-13), and a Dependent always
 * has a Guardian (HH-19). Asked before a Full Member lowers their role or leaves.
 */
async function lastOne(scoped: Scoped<PeopleTables>, personId: string): Promise<string | null> {
  const full = await scoped.selectFrom('member').select('id').where('role', '=', 'full').where('left_at', 'is', null).execute()
  if (full.length <= 1) return 'There must always be a Full Member, and you are the last one.'
  const wards = scoped.selectFrom('guardian').select('person_id').where('guardian_id', '=', personId)
  const sole = await scoped
    .selectFrom('guardian')
    .leftJoin('member', 'member.personId', 'guardian.person_id')
    .select('guardian.person_id')
    .where('guardian.person_id', 'in', wards)
    .where('member.id', 'is', null)
    .groupBy('guardian.person_id')
    .having((eb) => eb.fn.countAll(), '=', 1)
    .executeTakeFirst()
  return sole ? 'You are the only Guardian of a Dependent. Name another Guardian first.' : null
}
