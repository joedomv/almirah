import { Hono } from 'hono'
import type { ExpressionBuilder } from 'kysely'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import { Refused, type Scoped } from '../../core/visibility/visibility.ts'
import { accountKinds, type AccountKind, type FinanceTables } from './schema/tables.ts'

// What is owed, so it counts against net worth (HLD-19).
const debts: readonly AccountKind[] = ['credit_card', 'loan', 'overdraft_loan']

/** What a Member may change on an Account. */
export interface AccountEdit {
  name?: string
  kind?: AccountKind
  institution?: string | null
  /** A Person's id, or null for the Almirah. */
  ownerId?: string | null
  private?: boolean
  inTotals?: boolean
}

/** What a Member sends to add an Account. Its one currency is set here and never changed (TXN-1). */
export interface AccountInput extends AccountEdit {
  name: string
  kind: AccountKind
  ownerId: string | null
  currency: string
  /** The balance today, in whole minor units. A later balance is a new Balance snapshot. */
  balanceMinor?: number | null
}

/** The fields of a JSON object that was sent, or null when it is not one. */
const fieldsOf = (body: unknown): Record<string, unknown> | null =>
  typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...body } : null

/** Checks the fields of an Account that were sent. Returns what is wrong, as a string. */
function checkedEdit(body: unknown): string | AccountEdit {
  const sent = fieldsOf(body)
  if (!sent) return 'Send the Account as a JSON object.'
  const edit: AccountEdit = {}
  if (sent.name !== undefined) {
    if (typeof sent.name !== 'string' || !sent.name.trim()) return 'Give the Account a name.'
    edit.name = sent.name.trim()
  }
  if (sent.kind !== undefined) {
    const kind = accountKinds.find((known) => known === sent.kind)
    if (!kind) return `The kind must be one of: ${accountKinds.join(', ')}.`
    edit.kind = kind
  }
  if (sent.institution !== undefined) {
    if (sent.institution !== null && typeof sent.institution !== 'string') return 'The institution must be text.'
    edit.institution = sent.institution?.trim() || null
  }
  if (sent.ownerId !== undefined) {
    if (sent.ownerId !== null && typeof sent.ownerId !== 'string') return 'Set ownerId to a Person, or to null for the Almirah.'
    edit.ownerId = sent.ownerId
  }
  for (const key of ['private', 'inTotals'] as const) {
    const value = sent[key]
    if (value === undefined) continue
    if (typeof value !== 'boolean') return `${key} must be true or false.`
    edit[key] = value
  }
  return edit
}

/** Checks a new Account: the fields above, and the ones it cannot do without. */
function checkedNew(body: unknown): string | AccountInput {
  const edit = checkedEdit(body)
  if (typeof edit === 'string') return edit
  const { name, kind, ownerId } = edit
  if (name === undefined) return 'Give the Account a name.'
  if (kind === undefined) return `The kind must be one of: ${accountKinds.join(', ')}.`
  if (ownerId === undefined) return 'Set ownerId to a Person, or to null for the Almirah.'
  const { currency, balanceMinor = null } = fieldsOf(body) ?? {}
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return 'The currency must be an ISO code, such as INR.'
  if (balanceMinor !== null && (typeof balanceMinor !== 'number' || !Number.isSafeInteger(balanceMinor))) return 'The balance must be whole minor units, such as paise.'
  return { ...edit, name, kind, ownerId, currency, balanceMinor }
}

/** The columns an input sets. */
const columns = (input: AccountEdit) => ({
  ...(input.name !== undefined && { name: input.name }),
  ...(input.kind !== undefined && { kind: input.kind }),
  ...(input.institution !== undefined && { institution: input.institution }),
  ...(input.ownerId !== undefined && { owner_id: input.ownerId }),
  ...(input.private !== undefined && { private: input.private ? 1 : 0 }),
  ...(input.inTotals !== undefined && { in_totals: input.inTotals ? 1 : 0 }),
})

/** The Accounts the Viewer can see, each with its newest Balance snapshot. */
async function accounts(scoped: Scoped<Tables>) {
  // The newest snapshot of the Account in the outer query; the caller picks its column.
  const newest = (eb: ExpressionBuilder<Tables, 'account'>) =>
    eb
      .selectFrom('balance_snapshot')
      .whereRef('balance_snapshot.account_id', '=', 'account.id')
      .orderBy('balance_snapshot.on_date', 'desc')
      .orderBy('balance_snapshot.id', 'desc')
      .limit(1)
  const rows = await scoped
    .selectFrom('account')
    .selectAll('account')
    .select((eb) => [newest(eb).select('balance_snapshot.amount_minor').as('balance_minor'), newest(eb).select('balance_snapshot.on_date').as('balance_on')])
    .orderBy('account.id')
    .execute()
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    institution: row.institution,
    currency: row.currency,
    ownerId: row.owner_id,
    private: row.private === 1,
    inTotals: row.in_totals === 1,
    balanceMinor: row.balance_minor,
    balanceOn: row.balance_on,
  }))
}

// Finance's own tables, and the People it names as Owners.
type Tables = FinanceTables & { person: { id: string } }

/** Runs a write, turning what the visibility rules refuse into an answer for the Member. */
async function written<T>(scoped: Scoped<Tables>, edit: AccountEdit, write: () => Promise<T>): Promise<{ ok: T } | { error: string; status: 400 | 403 }> {
  // A Person this Viewer cannot see is, to them, no Person at all.
  if (typeof edit.ownerId === 'string' && !(await scoped.selectFrom('person').select('id').where('id', '=', edit.ownerId).executeTakeFirst())) {
    return { error: 'The Owner must be a Person of this Almirah.', status: 400 }
  }
  try {
    return { ok: await write() }
  } catch (e) {
    if (e instanceof Refused) return { error: e.message, status: 403 }
    throw e
  }
}

export function routes(core: Core) {
  return new Hono<SignedIn<Tables>>()
    .use(core.signedIn<Tables>())
    .get('/accounts', async (c) => c.json({ accounts: await accounts(c.var.scoped), asVisibleToYou: await c.var.scoped.hidesAny('account') }, 200))
    // TXN-5: an Account added by hand, with its balance today if given.
    .post(
      '/accounts',
      validator('json', (body: unknown, c) => {
        const input = checkedNew(body)
        return typeof input === 'string' ? c.json({ error: input }, 400) : input
      }),
      async (c) => {
        const input = c.req.valid('json')
        const balanceMinor = input.balanceMinor ?? null
        const id = newId()
        // The Account and its first balance are saved together or not at all.
        const result = await written(c.var.scoped, input, () =>
          c.var.scoped.transaction(async (write) => {
            await write.insert('account', { id, institution: null, private: 0, in_totals: 1, currency: input.currency, ...columns(input), name: input.name, kind: input.kind, owner_id: input.ownerId })
            if (balanceMinor !== null) {
              const on_date = new Date(core.now()).toISOString().slice(0, 10)
              await write.insert('balance_snapshot', { id: newId(), account_id: id, on_date, amount_minor: balanceMinor, source: 'member' })
            }
          }),
        )
        return 'error' in result ? c.json({ error: result.error }, result.status) : c.json({ id }, 201)
      },
    )
    .patch(
      '/accounts/:id',
      validator('json', (body: unknown, c) => {
        const input = checkedEdit(body)
        return typeof input === 'string' ? c.json({ error: input }, 400) : input
      }),
      async (c) => {
        const edit = c.req.valid('json')
        const result = await written(c.var.scoped, edit, () => c.var.scoped.update('account', c.req.param('id'), columns(edit)))
        if ('error' in result) return c.json({ error: result.error }, result.status)
        return result.ok ? c.json({ ok: true }, 200) : c.json({ error: 'There is no Account with that id.' }, 404)
      },
    )
    // HLD-19: what the Viewer's Accounts are worth, one total per currency.
    // shortcut: no conversion to the Home currency yet (TXN-30): that needs exchange rates, which arrive with Holdings.
    .get('/net-worth', async (c) => {
      const totals = new Map<string, number>()
      for (const account of await accounts(c.var.scoped)) {
        if (!account.inTotals || account.balanceMinor === null) continue
        const signed = debts.includes(account.kind) ? -account.balanceMinor : account.balanceMinor
        totals.set(account.currency, (totals.get(account.currency) ?? 0) + signed)
      }
      return c.json(
        { totals: [...totals].sort().map(([currency, amountMinor]) => ({ currency, amountMinor })), asVisibleToYou: await c.var.scoped.hidesAny('account') },
        200,
      )
    })
}
