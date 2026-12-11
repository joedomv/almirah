import type { Core } from '../../core/core.ts'
import { accountPath, isDay, MAX_ROWS, payeeOf, scopeInput, staleNote, tooLong, transactionTitle, unknownInputs, type FinanceTool } from './ask-common.ts'
import { categoryName } from './catalogue.ts'
import { billsOf } from './bill-routes.ts'
import type { CycleStatus } from './bills.ts'
import { addDays } from './prices/days.ts'
import { valuer } from './prices/valuation.ts'

// Finance's Ask tools that list records (ASK-5): Accounts, Transactions and Bills. Every figure goes out through `run`.

/** ASK-5: the Accounts in scope, by Owner (ASK-6), each with its kind, Owner and value today, worked out as net worth does. */
export const accountsTool = (core: Core): FinanceTool => ({
  name: 'accounts',
  description:
    'The Accounts in scope, by Owner, each with its kind, its Owner and what it is worth today in the Home currency (a debt below zero), as the app works it out. The Almirah\'s own Accounts are only in the "almirah" scope. At most 50.',
  inputSchema: { type: 'object', properties: { scope: scopeInput }, required: ['scope'], additionalProperties: false },
  async run(input, run) {
    const { scope, ...extra } = input
    const unknown = unknownInputs(extra)
    if (unknown) return { error: unknown }
    const persons = run.persons(scope)
    if (typeof persons === 'string') return { error: persons }
    const rows = await run.read
      .selectFrom('account')
      .select(['id', 'name', 'kind', 'owner_id', 'private'])
      .where('proposed_for', 'is', null)
      .$if(persons !== undefined, (q) => q.where('owner_id', 'in', persons!))
      .execute()
    rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    const home = await core.homeCurrency()
    const value = await valuer(run.read, rows.map((row) => row.id), run.today, run.today, home)
    let stale = 0
    const shown = rows.slice(0, run.rows(Math.min(rows.length, MAX_ROWS)))
    const listed = shown.map((row) => {
      const worth = value.account(row.id, run.today)
      stale += worth?.stale ?? 0
      // Not valued: nothing dated tells its value, or nothing in it could be valued (no price, no rate).
      const valued = worth !== undefined && !(worth.unvalued > 0 && worth.valueMinor === 0)
      return {
        name: run.label(row.name),
        kind: row.kind,
        owner: row.owner_id === null ? 'the Almirah' : run.person(row.owner_id),
        ...(row.private === 1 && { private: true }),
        value: valued ? run.amount(worth.valueMinor, home) : 'not valued',
      }
    })
    const notes = staleNote(stale, run)
    return {
      result: { on: run.date(run.today), accounts: listed, ...(rows.length > shown.length && { notListed: `and ${run.count(rows.length - shown.length)} more` }), ...(notes.length && { note: notes[0] }) },
      links: shown.map((row) => ({ table: 'account', id: row.id, title: row.name, path: accountPath(row.id) })),
      used: { account: rows.map((row) => row.id) },
      asVisibleToYou: await run.read.hidesAny('account', persons && { owner_id: persons }),
      notes,
    }
  },
})

const ORDERS = ['newest', 'largest'] as const
/** How many rows `list_transactions` gives when no limit is asked for. */
const DEFAULT_LIMIT = 20

/**
 * ASK-5, ASK-9: Transactions matching filters, up to a limit. The scope is the Spender (ASK-6); a credit has none, so it is
 * in the scope of its Account's Owner. Filters compare names as the model is sent them: a Category, or its group for all
 * of the group's; a Payee by name or stand-in; an Account by name.
 */
export const listTransactions: FinanceTool = {
  name: 'list_transactions',
  description:
    'Transactions between two days, inclusive, matching optional filters: direction, category (a Category such as "Food & Dining › Groceries", or a group such as "Food & Dining" for all of it), payee (a name or stand-in, as results give it) and account (its name as results give it). Newest first, or largest first; at most limit rows (default 20, at most 50), and how many matched. Transfers between the family\'s own Accounts are marked.',
  inputSchema: {
    type: 'object',
    properties: {
      scope: scopeInput,
      from: { type: 'string', description: 'First day, YYYY-MM-DD.' },
      to: { type: 'string', description: 'Last day, YYYY-MM-DD.' },
      direction: { type: 'string', enum: ['debit', 'credit'] },
      category: { type: 'string' },
      payee: { type: 'string' },
      account: { type: 'string' },
      order: { type: 'string', enum: [...ORDERS] },
      limit: { type: 'integer', minimum: 1, maximum: MAX_ROWS },
    },
    required: ['scope', 'from', 'to'],
    additionalProperties: false,
  },
  async run(input, run) {
    const { scope, from, to, direction, category, payee, account, order = 'newest', limit = DEFAULT_LIMIT, ...extra } = input
    const unknown = unknownInputs(extra)
    if (unknown) return { error: unknown }
    if (!isDay(from) || !isDay(to)) return { error: 'from and to must be days, written YYYY-MM-DD.' }
    if (from > to) return { error: 'from must not be after to.' }
    const long = tooLong(from, to)
    if (long) return { error: long }
    const wanted = direction === 'debit' || direction === 'credit' ? direction : undefined
    if (direction !== undefined && wanted === undefined) return { error: 'direction must be debit or credit.' }
    for (const [key, value] of Object.entries({ category, payee, account })) if (value !== undefined && (typeof value !== 'string' || !value.trim())) return { error: `${key} must be a name.` }
    if (!ORDERS.some((known) => known === order)) return { error: 'order must be newest or largest.' }
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_ROWS) return { error: `limit must be a whole number from 1 to ${MAX_ROWS}.` }
    const persons = run.persons(scope)
    if (typeof persons === 'string') return { error: persons }

    const rows = await run.read
      .selectFrom('transaction')
      .innerJoin('account', 'account.id', 'transaction.account_id')
      .leftJoin('payee', 'payee.id', 'transaction.payee_id')
      .leftJoin('category', 'category.id', 'transaction.category_id')
      .leftJoin('category as grp', 'grp.id', 'category.parent_id')
      .select((eb) => [
        'transaction.id',
        'transaction.on_date',
        'transaction.amount_minor',
        'transaction.currency',
        'transaction.direction',
        'transaction.spender_id',
        'account.id as account_id',
        'account.name as account_name',
        'account.owner_id',
        'payee.id as payee_id',
        'payee.name as payee_name',
        'payee.kind as payee_kind',
        'category.name as category_name',
        'grp.name as group_name',
        eb.selectFrom('transfer').select('transfer.id').where((t) => t.or([t('transfer.debit_id', '=', t.ref('transaction.id')), t('transfer.credit_id', '=', t.ref('transaction.id'))])).limit(1).as('transfer_id'),
      ])
      .where('account.proposed_for', 'is', null)
      .where('transaction.on_date', '>=', from)
      .where('transaction.on_date', '<=', to)
      .$if(wanted !== undefined, (q) => q.where('transaction.direction', '=', wanted!))
      .execute()
    const named = (row: (typeof rows)[number]) => ({
      payee: payeeOf(row, run),
      category: row.category_name ? run.label(categoryName(row.group_name, row.category_name)) : 'Uncategorised',
      group: row.category_name ? run.label(row.group_name ?? row.category_name) : 'Uncategorised',
      account: run.label(row.account_name),
    })
    const matching = rows
      .filter((row) => persons === undefined || persons.includes(row.spender_id ?? (row.direction === 'credit' ? (row.owner_id ?? '') : '')))
      .map((row) => ({ row, names: named(row) }))
      .filter(({ names }) => (category === undefined || names.category === category || names.group === category) && (payee === undefined || names.payee === payee) && (account === undefined || names.account === account))
      .sort((a, b) => (order === 'largest' ? b.row.amount_minor - a.row.amount_minor : 0) || b.row.on_date.localeCompare(a.row.on_date) || a.row.id.localeCompare(b.row.id))
    const listed = matching.slice(0, run.rows(Math.min(limit, matching.length)))
    return {
      result: {
        from: run.date(from),
        to: run.date(to),
        matched: run.count(matching.length),
        rows: listed.map(({ row, names }) => ({
          date: run.date(row.on_date),
          direction: row.direction,
          amount: run.amount(row.amount_minor, row.currency),
          account: names.account,
          ...(names.payee && { payee: names.payee }),
          category: names.category,
          ...(row.spender_id && { spender: run.person(row.spender_id) }),
          ...(row.transfer_id && { transfer: true }),
        })),
        ...(matching.length > listed.length && { notListed: `and ${run.count(matching.length - listed.length)} more` }),
      },
      links: listed.map(({ row }) => ({ table: 'transaction', id: row.id, title: transactionTitle(row), path: accountPath(row.account_id, row.id) })),
      // Every Transaction that matched, and its Account: what "matched" counts.
      // The Transfers behind each flag too: with one no longer seen, the answer says nothing of it (review finding 3).
      used: { account: [...new Set(matching.map(({ row }) => row.account_id))], transaction: matching.map(({ row }) => row.id), transfer: matching.flatMap(({ row }) => (row.transfer_id ? [row.transfer_id] : [])) },
      asVisibleToYou: await run.read.hidesAny('account'),
    }
  },
}

const CYCLE_STATUSES: readonly CycleStatus[] = ['upcoming', 'due', 'overdue', 'paid', 'skipped']
/** The period `bills` reads when none is asked for: Cycles due from 90 days ago to 60 days ahead. */
const BILLS_BACK_DAYS = 90
const BILLS_AHEAD_DAYS = 60

/** ASK-5: Bills and their Cycles, by status and period, as the Bills screen works them out (`billsOf`). Scope: the Owner of each Bill's Account. */
export const billsTool: FinanceTool = {
  name: 'bills',
  description: `Bills in scope (by the Owner of the Account each is about) and their Cycles due in a period, each Cycle with its due date, expected amount and status today (upcoming, due, overdue, paid, skipped). The period is from ${BILLS_BACK_DAYS} days ago to ${BILLS_AHEAD_DAYS} days ahead unless given; status keeps only Cycles of that status.`,
  inputSchema: {
    type: 'object',
    properties: { scope: scopeInput, from: { type: 'string', description: 'First due date, YYYY-MM-DD.' }, to: { type: 'string', description: 'Last due date, YYYY-MM-DD.' }, status: { type: 'string', enum: [...CYCLE_STATUSES] } },
    required: ['scope'],
    additionalProperties: false,
  },
  async run(input, run) {
    const { scope, from = addDays(run.today, -BILLS_BACK_DAYS), to = addDays(run.today, BILLS_AHEAD_DAYS), status, ...extra } = input
    const unknown = unknownInputs(extra)
    if (unknown) return { error: unknown }
    if (!isDay(from) || !isDay(to)) return { error: 'from and to must be days, written YYYY-MM-DD.' }
    if (from > to) return { error: 'from must not be after to.' }
    const long = tooLong(from, to)
    if (long) return { error: long }
    if (status !== undefined && !CYCLE_STATUSES.some((known) => known === status)) return { error: `status must be one of: ${CYCLE_STATUSES.join(', ')}.` }
    const persons = run.persons(scope)
    if (typeof persons === 'string') return { error: persons }

    const bills = (await billsOf(run.read, run.today, persons))
      .map((bill) => ({ ...bill, cycles: bill.cycles.filter((cycle) => cycle.dueOn >= from && cycle.dueOn <= to && (status === undefined || cycle.status === status)) }))
      // With no status asked for, a Bill with no Cycle in the period is still listed.
      .filter((bill) => status === undefined || bill.cycles.length > 0)
    const accountIds = [...new Set(bills.map((bill) => bill.accountId))]
    const payeeIds = [...new Set(bills.flatMap((bill) => (bill.payeeId ? [bill.payeeId] : [])))]
    const accounts = new Map(accountIds.length ? (await run.read.selectFrom('account').select(['id', 'name']).where('id', 'in', accountIds).execute()).map((row) => [row.id, row.name]) : [])
    const payees = new Map(payeeIds.length ? (await run.read.selectFrom('payee').select(['id', 'name', 'kind']).where('id', 'in', payeeIds).execute()).map((row) => [row.id, row]) : [])
    /**
     * A Bill's name may come from a Payee's name or a payment's own words (CAT-17), so it goes out only when it cannot name
     * a person: a card's, loan's or interest Bill, or one whose Payee is a business. A person's Bill is named by its Payee's
     * stand-in, and one with no Payee seen by its Account (review finding 2).
     */
    const sentName = (bill: (typeof bills)[number]) => {
      const payee = bill.payeeId ? payees.get(bill.payeeId) : undefined
      if (bill.kind !== 'payee' || payee?.kind === 'business') return run.label(bill.name)
      return payee ? `Bill to ${run.payee(payee.id)}` : `A Bill on ${run.label(accounts.get(bill.accountId) ?? '')}`
    }
    const named = bills.map((bill) => ({ bill, name: sentName(bill) })).sort((a, b) => a.name.localeCompare(b.name) || a.bill.id.localeCompare(b.bill.id))
    const listed = named.slice(0, MAX_ROWS).map((one) => ({ ...one, cycles: one.bill.cycles.slice(0, run.rows(one.bill.cycles.length)) }))
    const cyclesLeft = named.reduce((n, one) => n + one.bill.cycles.length, 0) - listed.reduce((n, one) => n + one.cycles.length, 0)
    return {
      result: {
        from: run.date(from),
        to: run.date(to),
        bills: listed.map(({ bill, name, cycles }) => {
          const payee = bill.payeeId ? payees.get(bill.payeeId) : undefined
          return {
            name,
            kind: bill.kind,
            account: run.label(accounts.get(bill.accountId) ?? ''),
            ...(payee && { payee: payeeOf({ payee_id: payee.id, payee_name: payee.name, payee_kind: payee.kind }, run) }),
            ...(bill.status !== 'confirmed' && { status: bill.status }),
            every: bill.every === 'days' ? `every ${run.count(bill.everyDays ?? 0)} days` : bill.every,
            expected: run.amount(bill.expectedMinor, bill.currency),
            ...(bill.fixed && { fixed: true }),
            cycles: cycles.map((cycle) => ({ dueOn: run.date(cycle.dueOn), expected: run.amount(cycle.expectedMinor, bill.currency), status: cycle.status })),
          }
        }),
        ...(bills.length > MAX_ROWS && { notListed: `and ${run.count(bills.length - MAX_ROWS)} more` }),
        ...(cyclesLeft > 0 && { cyclesNotListed: `and ${run.count(cyclesLeft)} more` }),
      },
      links: listed.map(({ bill }) => ({ table: 'bill', id: bill.id, title: bill.name, path: '/bills' })),
      used: { bill: bills.map((bill) => bill.id), cycle: bills.flatMap((bill) => bill.cycles.map((cycle) => cycle.id)), account: [...accounts.keys()] },
      asVisibleToYou: await run.read.hidesAny('account', persons && { owner_id: persons }),
    }
  },
}
