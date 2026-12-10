import { masked, type Asking, type Core, type Link, type ToolRun } from '../../core/core.ts'
import type { Tables } from './schema/tables.ts'
import { groupings, groupOf, noRates, spentIn, totalled, type Grouping, type SpentRow } from './spending.ts'

// Finance's Ask tools (ASK-5). Every sum is worked out here, in code (ASK-11); the model only reads the results.

/** The most Transactions a result lists when rows are asked for (ASK-9). */
const MAX_ROWS = 50

/** Minor units as the decimal a Member reads: 123450 is "1234.50" (TXN-29: every currency here has hundredths). */
export const decimal = (minor: number) => `${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`

const DAY = /^\d{4}-\d{2}-\d{2}$/
/** A day that exists: "2026-02-30" parses to another day, and "2026-12-32" to none. */
const isDay = (value: unknown): value is string => {
  const time = typeof value === 'string' && DAY.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(String(value))
}

const accountPath = (id: string) => `/manage/account?id=${id}`

/**
 * A Payee as the model is sent it: a business by its name, masked; a person, or a name that may be one, by a handle
 * (CAT-3: such names go to no cloud model).
 */
const payeeOf = (row: Pick<SpentRow, 'payee_name' | 'payee_kind'>, run: ToolRun<Tables>) => (row.payee_name === null ? null : row.payee_kind === 'business' ? masked(row.payee_name) : run.handle(row.payee_name, 'Payee'))

const spendingSummary = (core: Core): Asking<Tables>['tools'][number] => ({
  name: 'spending_summary',
  description:
    'Spending (debits less refunds, leaving out Transfers) between two days, inclusive, totalled and grouped by category, payee, spender or account. Amounts are decimals in the given currency. Set rows to true to also list the Transactions (at most 50).',
  inputSchema: {
    type: 'object',
    properties: {
      scope: { description: 'Whose spending: "almirah" for the whole family, or a list of people by handle, such as ["Person A"].', anyOf: [{ const: 'almirah' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] },
      from: { type: 'string', description: 'First day, YYYY-MM-DD.' },
      to: { type: 'string', description: 'Last day, YYYY-MM-DD.' },
      by: { type: 'string', enum: [...groupings] },
      rows: { type: 'boolean', description: 'Also list the Transactions.' },
    },
    required: ['scope', 'from', 'to', 'by'],
    additionalProperties: false,
  },
  async run(input, run) {
    const { scope, from, to, by, rows, ...extra } = input
    // ASK-8: anything else is an error the model can correct.
    if (Object.keys(extra).length > 0) return { error: `Unknown inputs: ${Object.keys(extra).join(', ')}.` }
    if (!isDay(from) || !isDay(to)) return { error: 'from and to must be days, written YYYY-MM-DD.' }
    if (from > to) return { error: 'from must not be after to.' }
    const grouping = groupings.find((known) => known === by)
    if (!grouping) return { error: `by must be one of: ${groupings.join(', ')}.` }
    if (rows !== undefined && typeof rows !== 'boolean') return { error: 'rows must be true or false.' }
    const persons = run.persons(scope)
    if (typeof persons === 'string') return { error: persons }

    const spent = await spentIn(run.scoped, { from, to, persons: persons?.join(',') })
    const handles = new Map(spent.flatMap((row) => (row.spender_id ? [[row.spender_id, run.personHandle(row.spender_id) ?? 'Someone else'] as const] : [])))
    const label = (row: SpentRow, as: Grouping) => {
      const group = groupOf(as, row, handles)
      if (as === 'payee') return { id: group.id, name: payeeOf(row, run) ?? group.name }
      return { id: group.id, name: as === 'spender' ? group.name : masked(group.name) }
    }
    // shortcut: no exchange rates until #57; a foreign amount is listed under `unconverted`, as Spending does.
    const total = totalled(
      spent.map((row) => ({ amountMinor: row.amount_minor, currency: row.currency, date: row.on_date, group: label(row, grouping) })),
      await core.homeCurrency(),
      noRates,
    )
    const listed = rows ? spent.slice(0, MAX_ROWS) : []
    const accounts = new Map(spent.map((row) => [row.account_id, row.account_name]))
    const links: Link[] = [
      ...[...accounts].map(([id, name]) => ({ table: 'account', id, title: name, path: accountPath(id) })),
      ...listed.map((row) => ({ table: 'transaction', id: row.id, title: `${row.on_date} · ${row.payee_name ?? 'No Payee'} · ${decimal(row.amount_minor)} ${row.currency}`, path: accountPath(row.account_id) })),
    ]
    return {
      result: {
        from,
        to,
        currency: total.currency,
        total: decimal(total.totalMinor),
        groups: total.groups.map((group) => ({ name: group.name, amount: decimal(group.amountMinor) })),
        ...(total.unconverted.length > 0 && { notConverted: total.unconverted.map((item) => ({ currency: item.currency, amount: decimal(item.amountMinor) })) }),
        ...(rows && {
          rows: listed.map((row) => ({ date: row.on_date, amount: decimal(row.amount_minor), currency: row.currency, account: masked(row.account_name), payee: payeeOf(row, run), category: label(row, 'category').name, spender: label(row, 'spender').name })),
          ...(spent.length > MAX_ROWS && { rowsLeftOut: spent.length - MAX_ROWS }),
        }),
      },
      links,
      asVisibleToYou: await run.scoped.hidesAny('account'),
    }
  },
})

/** Finance's part of Ask: its tools, and Accounts and Transactions to ask about (ASK-2). */
export const asking = (core: Core): Asking<Tables> => ({
  tools: [spendingSummary(core)],
  about: {
    account: async (id, run) => {
      const account = await run.scoped.selectFrom('account').select(['id', 'name', 'kind']).where('id', '=', id).where('proposed_for', 'is', null).executeTakeFirst()
      return account && { text: `the Account "${masked(account.name)}", a ${account.kind} account.`, link: { table: 'account', id: account.id, title: account.name, path: accountPath(account.id) } }
    },
    transaction: async (id, run) => {
      const t = await run.scoped
        .selectFrom('transaction')
        .innerJoin('account', 'account.id', 'transaction.account_id')
        .leftJoin('payee', 'payee.id', 'transaction.payee_id')
        .select(['transaction.id', 'transaction.on_date', 'transaction.amount_minor', 'transaction.currency', 'transaction.direction', 'account.id as account_id', 'account.name as account_name', 'payee.name as payee_name', 'payee.kind as payee_kind'])
        .where('transaction.id', '=', id)
        .where('account.proposed_for', 'is', null)
        .executeTakeFirst()
      if (!t) return undefined
      const payee = payeeOf(t, run)
      return {
        text: `a ${t.direction} of ${decimal(t.amount_minor)} ${t.currency} on ${t.on_date}, on the Account "${masked(t.account_name)}"${payee ? `, ${t.direction === 'debit' ? 'to' : 'from'} ${payee}` : ''}.`,
        link: { table: 'transaction', id: t.id, title: `${t.on_date} · ${t.payee_name ?? 'No Payee'} · ${decimal(t.amount_minor)} ${t.currency}`, path: accountPath(t.account_id) },
      }
    },
  },
})
