import type { Asking, Core, Link, ToolRun } from '../../core/core.ts'
import { UNCHECKED } from './investments.ts'
import type { Tables } from './schema/tables.ts'
import { netWorthOf, TooLarge } from './prices/net-worth.ts'
import { ratesOf } from './prices/valuation.ts'
import { groupings, groupOf, spentIn, totalled, type Grouping, type SpentRow } from './spending.ts'
import { holdingsOf } from './statements/holdings.ts'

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
    // TXN-30: each foreign amount at its day's rate; one with no rate is listed under `notConverted`, as Spending does.
    const home = await core.homeCurrency()
    const total = totalled(
      spent.map((row) => ({ amountMinor: row.amount_minor, currency: row.currency, date: row.on_date, group: label(row, grouping) })),
      home,
      await ratesOf(run.read, home, to),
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

/** HLD-29: what a total that includes Holdings without a current price says, in the result and in every answer. */
const staleNote = (stale: number, run: ToolRun<Tables>) => (stale ? [`It includes ${run.count(stale)} holding${stale === 1 ? '' : 's'} without a current price.`] : [])
/** Review finding 3: and one with Holdings worked out from emails that no one has checked. */
const uncheckedNote = (unchecked: number, run: ToolRun<Tables>) => (unchecked ? [`It includes ${run.count(unchecked)} holding${unchecked === 1 ? '' : 's'} worked out from emails; not checked.`] : [])

/** The scope and day every value tool takes. */
const valueInputs = {
  scope: { description: 'Whose: "almirah" for the whole family, or a list of people by stand-in, such as ["Person A"].', anyOf: [{ const: 'almirah' }, { type: 'array', items: { type: 'string' }, minItems: 1 }] },
  on: { type: 'string', description: 'The day, YYYY-MM-DD; today when left out.' },
} satisfies NonNullable<Asking<Tables>['tools'][number]['inputSchema']['properties']>

/** The scope's Persons and the day, checked (ASK-8); a string is the error to send back. */
function scopeAndDay(input: Record<string, unknown>, run: ToolRun<Tables>) {
  const { scope, on, ...extra } = input
  if (Object.keys(extra).length > 0) return `Unknown inputs: ${Object.keys(extra).join(', ')}.`
  if (on !== undefined && !isDay(on)) return 'on must be a day, written YYYY-MM-DD.'
  if (typeof on === 'string' && on > run.today) return 'on must not be after today.'
  const persons = run.persons(scope)
  if (typeof persons === 'string') return persons
  return { persons, on: typeof on === 'string' ? on : run.today }
}

const netWorth = (core: Core): Asking<Tables>['tools'][number] => ({
  name: 'net_worth',
  description: 'Net worth on a day: what the Accounts in scope are worth, debts taken off, in the Home currency, as worked out by the app. When the result has a note, the answer must say it.',
  inputSchema: { type: 'object', properties: valueInputs, required: ['scope'], additionalProperties: false },
  async run(input, run) {
    const asked = scopeAndDay(input, run)
    if (typeof asked === 'string') return { error: asked }
    const worth = await netWorthOf(run.read, { persons: asked.persons, on: asked.on }, run.today, await core.homeCurrency()).catch((e: unknown) => {
      if (e instanceof TooLarge) return e
      throw e
    })
    if (worth instanceof TooLarge) return { error: worth.message }
    const accounts = await run.read.selectFrom('account').select('id').where('proposed_for', 'is', null).where('in_totals', '=', 1).$if(asked.persons !== undefined, (q) => q.where('owner_id', 'in', asked.persons!.length ? asked.persons! : [''])).execute()
    const notes = [...staleNote(worth.stale, run), ...uncheckedNote(worth.unchecked, run)]
    return {
      result: { on: run.date(asked.on), total: run.amount(worth.totalMinor, worth.currency), ...(worth.unvalued > 0 && { notValued: run.count(worth.unvalued) }), ...(notes.length && { note: notes.join(' ') }) },
      links: [],
      used: { account: accounts.map((account) => account.id) },
      asVisibleToYou: worth.asVisibleToYou,
      notes,
    }
  },
})

/** HLD-13, HLD-30: a tag in words. */
const TAGS = { 'no-current-price': 'no current price', 'from-statement': 'valued from statement', 'not-valued': 'not valued', 'too-large': 'too large to value exactly' } as const

const holdingsTool = (core: Core): Asking<Tables>['tools'][number] => ({
  name: 'holdings',
  description: 'The Holdings in scope on a day, by asset class, each with its value in the Home currency, the day its price or statement is from, and its tag when it has no current price, is valued from a statement, or is not valued. At most 50. When the result has a note, the answer must say it.',
  inputSchema: { type: 'object', properties: valueInputs, required: ['scope'], additionalProperties: false },
  async run(input, run) {
    const asked = scopeAndDay(input, run)
    if (typeof asked === 'string') return { error: asked }
    const held = await holdingsOf(run.read, { on: asked.on, persons: asked.persons }, run.today, await core.homeCurrency()).catch((e: unknown) => {
      if (e instanceof TooLarge) return e
      throw e
    })
    if (held instanceof TooLarge) return { error: held.message }
    const all = held.groups.flatMap((group) => group.holdings)
    let listed = 0
    const notes = [...staleNote(held.stale, run), ...uncheckedNote(held.unchecked, run)]
    return {
      result: {
        on: run.date(asked.on),
        total: run.amount(held.groups.reduce((sum, group) => sum + group.valueMinor, 0), held.currency),
        groups: held.groups.map((group) => ({
          assetClass: group.assetClass,
          value: run.amount(group.valueMinor, held.currency),
          holdings: group.holdings
            .filter(() => listed++ < MAX_ROWS)
            .map((holding) => ({ name: run.label(holding.name), account: run.label(holding.account), value: holding.valueMinor === null ? 'not valued' : run.amount(holding.valueMinor, held.currency), ...(holding.valuedOn && { valuedOn: run.date(holding.valuedOn) }), ...(holding.tag && { tag: TAGS[holding.tag] }), ...(holding.returns.units === 'unchecked' && { units: UNCHECKED }) })),
        })),
        ...(all.length > MAX_ROWS && { notListed: `and ${run.count(all.length - MAX_ROWS)} more` }),
        ...(notes.length && { note: notes.join(' ') }),
      },
      links: [],
      used: { holding: all.map((holding) => holding.id) },
      asVisibleToYou: held.asVisibleToYou,
      notes,
    }
  },
})

/** Finance's part of Ask: its tools, and Accounts and Transactions to ask about (ASK-2). */
export const asking = (core: Core): Asking<Tables> => ({
  tools: [spendingSummary(core), netWorth(core), holdingsTool(core)],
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
