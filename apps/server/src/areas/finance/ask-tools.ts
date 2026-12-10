import type { Asking, Core, Link, ToolRun } from '../../core/core.ts'
import type { Tables } from './schema/tables.ts'
import { groupings, groupOf, noRates, spentIn, totalled, type Grouping, type SpentRow } from './spending.ts'

// Finance's Ask tools (ASK-5). Every sum is worked out here, in code; every figure and name goes out through `run`, which
// writes it as it may be sent and as the answer may use it (ASK-11, ASK-16).

/** The most Transactions a result lists when rows are asked for, and the most groups (ASK-9, review finding 9). */
const MAX_ROWS = 50
const MAX_GROUPS = 50

const DAY = /^\d{4}-\d{2}-\d{2}$/
/** A day that exists: "2026-02-30" parses to another day, and "2026-12-32" to none. */
const isDay = (value: unknown): value is string => {
  const time = typeof value === 'string' && DAY.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(String(value))
}

/** Where the app shows an Account, and with a Transaction, that row on it (review finding 14). */
export const accountPath = (accountId: string, transactionId?: string) => `/manage/account?id=${accountId}${transactionId ? `&transaction=${transactionId}` : ''}`

/** A Payee as the model is sent it: a business by its name; a person, or a name that may be one, by a stand-in (CAT-3). */
const payeeOf = (row: { payee_id: string | null; payee_name: string | null; payee_kind: string | null }, run: ToolRun<Tables>) =>
  row.payee_id === null || row.payee_name === null ? null : row.payee_kind === 'business' ? run.label(row.payee_name) : run.payee(row.payee_id)

/** A Transaction as a link names it, for the Member only. */
const transactionTitle = (row: { on_date: string; payee_name: string | null; amount_minor: number; currency: string }) => `${row.on_date} · ${row.payee_name ?? 'No Payee'} · ${(row.amount_minor / 100).toFixed(2)} ${row.currency}`

const spendingSummary = (core: Core): Asking<Tables>['tools'][number] => ({
  name: 'spending_summary',
  description:
    'Spending (debits less refunds, leaving out Transfers) between two days, inclusive, totalled and grouped by category, payee, spender or account, at most 50 groups. Set rows to true to also list the Transactions (at most 50).',
  inputSchema: {
    type: 'object',
    properties: {
      scope: { description: 'Whose spending: "almirah" for the whole family, or a list of people by stand-in, such as ["Person A"].', anyOf: [{ const: 'almirah' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] },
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

    const spent = await spentIn(run.read, { from, to, persons: persons?.join(',') })
    const label = (row: SpentRow, as: Grouping) => {
      const group = groupOf(as, row, new Map())
      if (as === 'payee') return { id: group.id, name: payeeOf(row, run) ?? group.name }
      if (as === 'spender') return { id: group.id, name: row.spender_id ? run.person(row.spender_id) : group.name }
      return { id: group.id, name: run.label(group.name) }
    }
    // shortcut: no exchange rates until #57; a foreign amount is listed under `notConverted`, as Spending does.
    const total = totalled(
      spent.map((row) => ({ amountMinor: row.amount_minor, currency: row.currency, date: row.on_date, group: label(row, grouping) })),
      await core.homeCurrency(),
      noRates,
    )
    const listed = rows ? spent.slice(0, MAX_ROWS) : []
    const accounts = new Map(spent.map((row) => [row.account_id, row.account_name]))
    const links: Link[] = [
      ...[...accounts].map(([id, name]) => ({ table: 'account', id, title: name, path: accountPath(id) })),
      ...listed.map((row) => ({ table: 'transaction', id: row.id, title: transactionTitle(row), path: accountPath(row.account_id, row.id) })),
    ]
    return {
      result: {
        from: run.date(from),
        to: run.date(to),
        total: run.amount(total.totalMinor, total.currency),
        transactions: run.count(spent.length),
        groups: total.groups.slice(0, MAX_GROUPS).map((group) => ({ name: group.name, amount: run.amount(group.amountMinor, total.currency) })),
        ...(total.groups.length > MAX_GROUPS && { notListed: `and ${run.count(total.groups.length - MAX_GROUPS)} more` }),
        ...(total.unconverted.length > 0 && { notConverted: total.unconverted.map((item) => run.amount(item.amountMinor, item.currency)) }),
        ...(rows && {
          rows: listed.map((row) => ({ date: run.date(row.on_date), amount: run.amount(row.amount_minor, row.currency), account: run.label(row.account_name), payee: payeeOf(row, run), category: label(row, 'category').name, spender: label(row, 'spender').name })),
          ...(spent.length > MAX_ROWS && { rowsNotListed: `and ${run.count(spent.length - MAX_ROWS)} more` }),
        }),
      },
      links,
      // Every Transaction summed, and its Account: the answer is shown only while the Member still sees them all (review finding 3).
      used: { account: [...accounts.keys()], transaction: spent.map((row) => row.id) },
      asVisibleToYou: await run.read.hidesAny('account'),
    }
  },
})

/** Finance's part of Ask: its tools, and Accounts and Transactions to ask about (ASK-2). */
export const asking = (core: Core): Asking<Tables> => ({
  tools: [spendingSummary(core)],
  about: {
    account: async (id, run) => {
      const account = await run.read.selectFrom('account').select(['id', 'name', 'kind']).where('id', '=', id).where('proposed_for', 'is', null).executeTakeFirst()
      return account && { text: `the Account "${run.label(account.name)}", a ${account.kind} account.`, link: { table: 'account', id: account.id, title: account.name, path: accountPath(account.id) }, used: { account: [account.id] } }
    },
    transaction: async (id, run) => {
      const t = await run.read
        .selectFrom('transaction')
        .innerJoin('account', 'account.id', 'transaction.account_id')
        .leftJoin('payee', 'payee.id', 'transaction.payee_id')
        .select(['transaction.id', 'transaction.on_date', 'transaction.amount_minor', 'transaction.currency', 'transaction.direction', 'account.id as account_id', 'account.name as account_name', 'payee.id as payee_id', 'payee.name as payee_name', 'payee.kind as payee_kind'])
        .where('transaction.id', '=', id)
        .where('account.proposed_for', 'is', null)
        .executeTakeFirst()
      if (!t) return undefined
      const payee = payeeOf(t, run)
      return {
        text: `a ${t.direction} of ${run.amount(t.amount_minor, t.currency)} on ${run.date(t.on_date)}, on the Account "${run.label(t.account_name)}"${payee ? `, ${t.direction === 'debit' ? 'to' : 'from'} ${payee}` : ''}.`,
        link: { table: 'transaction', id: t.id, title: transactionTitle(t), path: accountPath(t.account_id, t.id) },
        used: { account: [t.account_id], transaction: [t.id] },
      }
    },
  },
})
