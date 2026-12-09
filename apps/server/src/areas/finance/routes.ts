import { Hono } from 'hono'
import type { ExpressionBuilder } from 'kysely'
import { validator } from 'hono/validator'
import type { Core, SignedIn } from '../../core/core.ts'
import { newId } from '../../core/db/id.ts'
import { Refused, type Scoped } from '../../core/visibility/visibility.ts'
import { accountKinds, type AccountKind, type FinanceTables } from './schema/tables.ts'

// What is owed, so it counts against net worth (HLD-19).
const debts: readonly AccountKind[] = ['credit_card', 'loan', 'overdraft_loan']

/** Reads the fields of an Account a Member may set. `all` demands the ones a new Account must have. Returns what is wrong, as a string. */
function accountFields(body: Record<string, unknown>, all: boolean) {
  const row: Partial<Omit<FinanceTables['account'], 'id'>> = {}
  const has = (key: string) => (all && ['name', 'kind', 'currency', 'ownerId'].includes(key)) || body?.[key] !== undefined
  if (has('name')) {
    if (typeof body.name !== 'string' || !body.name.trim()) return 'Give the Account a name.'
    row.name = body.name.trim()
  }
  if (has('kind')) {
    if (!accountKinds.includes(body.kind as AccountKind)) return `The kind must be one of: ${accountKinds.join(', ')}.`
    row.kind = body.kind as AccountKind
  }
  if (has('institution')) {
    if (body.institution !== null && typeof body.institution !== 'string') return 'The institution must be text.'
    row.institution = body.institution?.trim() || null
  }
  // An Account keeps its one currency (TXN-1), so it is set only when the Account is added.
  if (all) {
    if (typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency)) return 'The currency must be an ISO code, such as INR.'
    row.currency = body.currency
  }
  if (has('ownerId')) {
    if (body.ownerId !== null && typeof body.ownerId !== 'string') return 'Set ownerId to a Person, or to null for the Almirah.'
    row.owner_id = body.ownerId
  }
  for (const [key, column] of [['private', 'private'], ['inTotals', 'in_totals']] as const) {
    if (!has(key)) continue
    if (typeof body[key] !== 'boolean') return `${key} must be true or false.`
    row[column] = body[key] ? 1 : 0
  }
  if (all) return { private: 0, in_totals: 1, institution: null, ...row }
  return row
}

/** The Accounts the Viewer can see, each with its newest Balance snapshot. */
async function accounts(scoped: Scoped<FinanceTables>) {
  const newest = (eb: ExpressionBuilder<FinanceTables, 'account'>, column: 'amount_minor' | 'on_date') =>
    eb
      .selectFrom('balance_snapshot')
      .select(`balance_snapshot.${column}`)
      .whereRef('balance_snapshot.account_id', '=', 'account.id')
      .orderBy('balance_snapshot.on_date', 'desc')
      .orderBy('balance_snapshot.id', 'desc')
      .limit(1)
  const rows = await scoped
    .selectFrom('account')
    .selectAll('account')
    .select((eb) => [newest(eb, 'amount_minor').as('balance_minor'), newest(eb, 'on_date').as('balance_on')])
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
    balanceMinor: row.balance_minor as number | null,
    balanceOn: row.balance_on as string | null,
  }))
}

/** Runs a write, turning what the visibility rules refuse into an answer for the Member. */
async function written<T>(write: () => Promise<T>): Promise<{ ok: T } | { error: string; status: 400 | 403 }> {
  try {
    return { ok: await write() }
  } catch (e) {
    if (e instanceof Refused) return { error: e.message, status: 403 }
    if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_FOREIGNKEY') return { error: 'The Owner must be a Person of this Almirah.', status: 400 }
    throw e
  }
}

export function routes(core: Core) {
  return new Hono<SignedIn<FinanceTables>>()
    .use(core.signedIn<FinanceTables>())
    .get('/accounts', async (c) => c.json({ accounts: await accounts(c.var.scoped), asVisibleToYou: await c.var.scoped.hidesAny('account') }, 200))
    // TXN-5: an Account added by hand, with its balance today if given.
    .post(
      '/accounts',
      validator('json', (body: Record<string, unknown>, c) => {
        const row = accountFields(body, true)
        if (typeof row === 'string') return c.json({ error: row }, 400)
        const balanceMinor = body.balanceMinor ?? null
        if (balanceMinor !== null && !Number.isSafeInteger(balanceMinor)) return c.json({ error: 'The balance must be whole minor units, such as paise.' }, 400)
        return { row: row as Omit<FinanceTables['account'], 'id'>, balanceMinor: balanceMinor as number | null }
      }),
      async (c) => {
        const { row, balanceMinor } = c.req.valid('json')
        const id = newId()
        const result = await written(async () => {
          await c.var.scoped.insert('account', { id, ...row })
          // shortcut: two writes, not one transaction: if the second fails the Account stays, with no balance yet, which is a state the app shows anyway.
          if (balanceMinor !== null) {
            const on_date = new Date(core.now()).toISOString().slice(0, 10)
            await c.var.scoped.insert('balance_snapshot', { id: newId(), account_id: id, on_date, amount_minor: balanceMinor, source: 'member' })
          }
        })
        return 'error' in result ? c.json({ error: result.error }, result.status) : c.json({ id }, 201)
      },
    )
    .patch(
      '/accounts/:id',
      validator('json', (body: Record<string, unknown>, c) => {
        const row = accountFields(body, false)
        return typeof row === 'string' ? c.json({ error: row }, 400) : { row }
      }),
      async (c) => {
        const result = await written(() => c.var.scoped.update('account', c.req.param('id'), c.req.valid('json').row))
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
