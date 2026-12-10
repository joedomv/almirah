import { Hono } from 'hono'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import { Refused, type Scoped, type Writer } from '../../core/visibility/visibility.ts'
import { kept } from './builtin-categories.ts'
import { categorise, isOn } from './categorising.ts'
import { thenQuestioned } from './questions.ts'
import type { Tables } from './schema/tables.ts'

// The Category list (CAT-5, CAT-11) and Payees (CAT-1 to CAT-4), mounted under `/api/finance`.

/** Why a Private Payee and a shared one are never one (open question 3). */
export const APART = "A Private Account's Payees and the shared ones are kept apart: they cannot be merged or swapped."

/** A Category as a Member reads it: "Food & Dining › Groceries", or a group's own name. */
export const categoryName = (group: string | null, name: string) => (group ? `${group} › ${name}` : name)

/** CAT-5: the list, each group followed by its Categories, as the Viewer sees it (a Limited Member: none). */
export async function categoriesOf(read: Pick<Scoped<Tables>, 'selectFrom'>) {
  const rows = await read.selectFrom('category').select(['id', 'name', 'parent_id', 'kind', 'builtin']).orderBy('id').execute()
  const groups = rows.filter((row) => row.parent_id === null)
  return groups.flatMap((group) =>
    [group, ...rows.filter((row) => row.parent_id === group.id)].map((row) => ({
      id: row.id,
      name: categoryName(row.parent_id ? group.name : null, row.name),
      parentId: row.parent_id,
      kind: row.kind,
      builtIn: row.builtin !== null,
    })),
  )
}

const fieldsOf = (body: unknown): Record<string, unknown> | null => (typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...body } : null)
const nameIn = (sent: Record<string, unknown> | null) => (typeof sent?.name === 'string' && sent.name.trim() ? sent.name.trim().slice(0, 80) : undefined)

/**
 * CAT-4: `from`'s Transactions that the Member sees and its aliases go to `into`, which keeps its rule, or takes `from`'s
 * when it has none; their Categories are chosen again. A Transaction whose Payee a Member chose keeps it. `from` goes,
 * unless a Transaction still names it (that one, or one the Member cannot see).
 */
export async function merge(write: Writer<Tables>, fromId: string, intoId: string): Promise<boolean | 'apart'> {
  const [from, into] = await Promise.all([fromId, intoId].map((id) => write.selectFrom('payee').select(['id', 'category_id', 'owner_id', 'private']).where('id', '=', id).executeTakeFirst()))
  if (!from || !into) return false
  // A Private Payee and a shared one stay apart (open question 3).
  if (!isOn(from, into)) return 'apart'
  if (!into.category_id && from.category_id) await write.update('payee', into.id, { category_id: from.category_id })
  for (const alias of await write.selectFrom('payee_alias').select('id').where('payee_id', '=', from.id).execute()) await write.update('payee_alias', alias.id, { payee_id: into.id })
  for (const t of await write.selectFrom('transaction').select(['id', 'member_set']).where('payee_id', '=', from.id).execute()) {
    // A Payee a Member chose for a Transaction stays (TXN-14, review finding 4); `from` then stays while it names it.
    if (JSON.parse(t.member_set).includes('payee_id')) continue
    await write.update('transaction', t.id, { payee_id: into.id })
    await categorise(write, t.id)
  }
  // A Bill, a dismissed suggestion too, goes with its Payee, so it keeps matching and is not suggested again (review finding 4).
  for (const bill of await write.selectFrom('bill').select('id').where('payee_id', '=', from.id).execute()) await write.update('bill', bill.id, { payee_id: into.id })
  try {
    await write.delete('payee', from.id)
  } catch (e) {
    if (!(e instanceof Refused)) throw e
  }
  return true
}

export function catalogueRoutes(core: Core) {
  return (
    new Hono<SignedIn<Tables>>()
      .get('/categories', core.signedIn<Tables>(), async (c) => c.json({ categories: await categoriesOf(c.var.scoped) }, 200))
      // CAT-5: a Full Member adds a group, or a Category under one. A Category takes its group's kind.
      .post(
        '/categories',
        core.signedIn<Tables>('full'),
        validator('json', (body: unknown, c) => {
          const sent = fieldsOf(body)
          const name = nameIn(sent)
          if (!name) return c.json({ error: 'Give the Category a name.' }, 400)
          const parentId = sent?.parentId ?? null
          if (parentId !== null && typeof parentId !== 'string') return c.json({ error: 'parentId must be a group, or null for a new group.' }, 400)
          const kind = sent?.kind ?? 'expense'
          if (kind !== 'expense' && kind !== 'income') return c.json({ error: 'kind must be expense or income.' }, 400)
          // A new group is for spending unless it says it is for income; a Category takes its group's kind.
          return { name, parentId, ...(kind === 'income' && { kind: 'income' as const }) }
        }),
        async (c) => {
          const { name, parentId, kind = 'expense' } = c.req.valid('json')
          const parent = parentId ? await c.var.scoped.selectFrom('category').select(['kind', 'parent_id']).where('id', '=', parentId).executeTakeFirst() : undefined
          if (parentId && (!parent || parent.parent_id !== null)) return c.json({ error: 'A Category goes under a group: the list has two levels.' }, 400)
          const id = newId()
          await c.var.scoped.insert('category', { id, name, parent_id: parentId, kind: parent?.kind ?? kind, builtin: null })
          return c.json({ id }, 201)
        },
      )
      .patch(
        '/categories/:id',
        core.signedIn<Tables>('full'),
        validator('json', (body: unknown, c) => {
          const name = nameIn(fieldsOf(body))
          return name ? { name } : c.json({ error: 'Give the Category a name.' }, 400)
        }),
        async (c) => ((await c.var.scoped.update('category', c.req.param('id'), { name: c.req.valid('json').name })) ? c.json({ ok: true }, 200) : c.json({ error: 'There is no Category with that id.' }, 404)),
      )
      // CAT-11: its Transactions and rules go to its parent, or to Uncategorised (the database does it, for every Member's).
      .delete('/categories/:id', core.signedIn<Tables>('full'), async (c) => {
        const id = c.req.param('id')
        const category = await c.var.scoped.selectFrom('category').select('builtin').where('id', '=', id).executeTakeFirst()
        if (!category) return c.json({ error: 'There is no Category with that id.' }, 404)
        if (kept.some((key) => key === category.builtin)) return c.json({ error: 'Payments to people wait under Uncategorised › People, so it stays.' }, 400)
        if (await c.var.scoped.selectFrom('category').select('id').where('parent_id', '=', id).executeTakeFirst()) return c.json({ error: 'Delete or move the Categories in this group first.' }, 400)
        await c.var.scoped.delete('category', id)
        return c.body(null, 204)
      })
      // CAT-1: the Payees of the Transactions the Viewer sees, with their aliases and rule.
      .get('/payees', core.signedIn<Tables>(), async (c) => {
        const payees = await c.var.scoped
          .selectFrom('payee')
          .leftJoin('category', 'category.id', 'payee.category_id')
          .leftJoin('category as grp', 'grp.id', 'category.parent_id')
          .select(['payee.id', 'payee.name', 'payee.kind', 'payee.category_id', 'category.name as rule_name', 'grp.name as group_name'])
          .orderBy('payee.name')
          .orderBy('payee.id')
          .execute()
        const aliases = await c.var.scoped.selectFrom('payee_alias').select(['payee_id', 'raw']).orderBy('raw').execute()
        return c.json(
          { payees: payees.map((p) => ({ id: p.id, name: p.name, kind: p.kind, rule: p.category_id && p.rule_name ? { id: p.category_id, name: categoryName(p.group_name, p.rule_name) } : null, aliases: aliases.filter((a) => a.payee_id === p.id).map((a) => a.raw) })) },
          200,
        )
      })
      // CAT-3, CAT-4: a Full Member renames a Payee, or says whether it is a person or a business.
      .patch(
        '/payees/:id',
        core.signedIn<Tables>('full'),
        validator('json', (body: unknown, c) => {
          const sent = fieldsOf(body)
          const name = nameIn(sent)
          const kind = sent?.kind
          if (kind !== undefined && kind !== 'person' && kind !== 'business') return c.json({ error: 'kind must be person or business.' }, 400)
          if (!name && kind === undefined) return c.json({ error: 'Send a new name, or a kind.' }, 400)
          return { ...(name && { name }), ...(kind !== undefined && { kind: kind === 'person' ? ('person' as const) : ('business' as const) }) }
        }),
        async (c) => {
          const { name, kind } = c.req.valid('json')
          const id = c.req.param('id')
          const done = await c.var.scoped.transaction(thenQuestioned(core.today(), async (write) => {
            if (!(await write.update('payee', id, { ...(name && { name, named_by: 'member' as const }), ...(kind && { kind }) }))) return false
            // A person with no rule waits under People; a business does not (CAT-12).
            if (kind) for (const t of await write.selectFrom('transaction').select('id').where('payee_id', '=', id).execute()) await categorise(write, t.id)
            return true
          }))
          return done ? c.json({ ok: true }, 200) : c.json({ error: 'There is no Payee with that id.' }, 404)
        },
      )
      .post(
        '/payees/:id/merge',
        core.signedIn<Tables>('full'),
        validator('json', (body: unknown, c) => {
          const into = fieldsOf(body)?.into
          return typeof into === 'string' ? { into } : c.json({ error: 'Say which Payee it becomes, as into.' }, 400)
        }),
        async (c) => {
          const { into } = c.req.valid('json')
          if (into === c.req.param('id')) return c.json({ error: 'A Payee cannot be merged into itself.' }, 400)
          const merged = await c.var.scoped.transaction(thenQuestioned(core.today(), (write) => merge(write, c.req.param('id'), into)))
          if (merged === 'apart') return c.json({ error: APART }, 400)
          return merged ? c.json({ id: into }, 200) : c.json({ error: 'There is no Payee with that id.' }, 404)
        },
      )
  )
}
