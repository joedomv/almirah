import type { Asking, Core, Link, ToolRun } from '../../core/core.ts'
import { UNCHECKED, UNCHECKED_XIRR, type HoldingReturns } from './investments.ts'
import type { Why } from './returns.ts'
import type { Tables } from './schema/tables.ts'
import { netWorthOf, TooLarge } from './prices/net-worth.ts'
import { ratesOf } from './prices/valuation.ts'
import { groupings, groupOf, spentIn, totalled, type Grouping, type SpentRow } from './spending.ts'
import { holdingsOf } from './statements/holdings.ts'
import { accountsTool, billsTool, listTransactions } from './ask-records.ts'
import { explainCardCycle, spendingAnomalies } from './ask-explain.ts'
import { accountPath, MAX_GROUPS, MAX_ROWS, payeeOf, scopeAndDay, staleNote, tooLong, transactionTitle, valueInputs, isDay } from './ask-common.ts'

// Finance's Ask tools (ASK-5). Every sum is worked out here, in code; every figure and name goes out through `run`, which
// writes it as it may be sent and as the answer may use it (ASK-11, ASK-16).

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
    const long = tooLong(from, to)
    if (long) return { error: long }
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
    const groups = total.groups.slice(0, run.rows(Math.min(total.groups.length, MAX_GROUPS)))
    const listed = rows ? spent.slice(0, run.rows(Math.min(spent.length, MAX_ROWS))) : []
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
        groups: groups.map((group) => ({ name: group.name, amount: run.amount(group.amountMinor, total.currency) })),
        ...(total.groups.length > groups.length && { notListed: `and ${run.count(total.groups.length - groups.length)} more` }),
        ...(total.unconverted.length > 0 && { notConverted: total.unconverted.map((item) => run.amount(item.amountMinor, item.currency)) }),
        ...(rows && {
          rows: listed.map((row) => ({ date: run.date(row.on_date), amount: run.amount(row.amount_minor, row.currency), account: run.label(row.account_name), payee: payeeOf(row, run), category: label(row, 'category').name, spender: label(row, 'spender').name })),
          ...(spent.length > listed.length && { rowsNotListed: `and ${run.count(spent.length - listed.length)} more` }),
        }),
      },
      links,
      // Every Transaction summed, and its Account: the answer is shown only while the Member still sees them all (review finding 3).
      used: { account: [...accounts.keys()], transaction: spent.map((row) => row.id) },
      asVisibleToYou: await run.read.hidesAny('account'),
    }
  },
})

/** Review finding 3: what a total with Holdings worked out from emails that no one has checked says, in the result and every answer. */
const uncheckedNote = (unchecked: number, run: ToolRun<Tables>) => (unchecked ? [`It includes ${run.count(unchecked)} holding${unchecked === 1 ? '' : 's'} worked out from emails; not checked.`] : [])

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

/**
 * HLD-17: why a figure of a Holding's return is not shown, in words with no figure in them, so an answer that repeats them
 * is still verified (ASK-11). Each is a declared state from `returnsFor` (investments.ts), never guessed here.
 */
const WHY: Record<Why, string> = {
  unsquared: 'not known: its Transactions add up to more units than it holds',
  'unknown-cost': 'not known: the cost of some units is not known',
  'no-value': 'not known: it has no value to set its cost against',
  incomplete: 'not known: some of the money that went in or out is not known',
  'too-large': 'not known: too large to work out exactly',
  'one-day': 'cannot be computed: all its money moved on one day',
  'one-way': 'cannot be computed: money only went one way',
  'several-rates': 'cannot be computed: money went in and out more than once, so more than one rate fits',
  beyond: 'not shown: past a total loss or a hundredfold gain a year',
  gap: 'not worked out: no statement was read for a month in between',
  unchecked: UNCHECKED_XIRR.replace(/\.$/, '').toLowerCase(),
}
const UNITS: Record<HoldingReturns['units'], string> = { statement: 'from a statement', confirmed: 'confirmed by a Member', unchecked: UNCHECKED }

/** HLD-17, review findings 3, 14: a Holding's return as the tool sends it: each figure declared through `run`, each state in words. */
function returnFor(r: HoldingReturns, currency: string, run: ToolRun<Tables>) {
  const units = UNITS[r.units]
  if ('not' in r.cost) return { units, cost: WHY[r.cost.because], gain: WHY[r.cost.because], xirr: WHY[r.cost.because] }
  const { unknownUnits, minor } = r.cost
  const whole = unknownUnits !== null && /^\d+$/.test(unknownUnits) && Number.isSafeInteger(Number(unknownUnits))
  const cost = unknownUnits === null ? run.amount(minor, currency) : `not known for ${whole ? `${run.count(Number(unknownUnits))} units` : 'some units'}: they were held before the oldest statement or email, and their cost was not given`
  return {
    units,
    cost,
    ...(unknownUnits !== null && minor > 0 && { costOfTheRest: run.amount(minor, currency) }),
    ...('not' in r.gain ? { gain: WHY[r.gain.because] } : { gain: run.amount(r.gain.minor, currency), gainIs: r.units === 'unchecked' ? 'unrealised, from recorded trades' : 'unrealised' }),
    ...('not' in r.xirr ? { xirr: WHY[r.xirr.because] } : { xirr: run.percent(r.xirr.rate * 100), ...(r.xirr.excluding && { xirrExcludes: r.xirr.excluding }) }),
  }
}

const holdingsTool = (core: Core): Asking<Tables>['tools'][number] => ({
  name: 'holdings',
  description: 'The Holdings in scope on a day, by asset class, each with its value in the Home currency, the day its price or statement is from, and its tag when it has no current price, is valued from a statement, or is not valued, and its return: where its units come from (a statement, confirmed by a Member, or worked out from emails and not checked), its cost, its unrealised gain and its XIRR, each a figure or why it is not shown, which the answer must say as given. At most 50. When the result has a note, the answer must say it.',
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
    const allowed = run.rows(Math.min(all.length, MAX_ROWS))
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
            .filter(() => listed++ < allowed)
            .map((holding) => ({ name: run.label(holding.name), account: run.label(holding.account), value: holding.valueMinor === null ? 'not valued' : run.amount(holding.valueMinor, held.currency), ...(holding.valuedOn && { valuedOn: run.date(holding.valuedOn) }), ...(holding.tag && { tag: TAGS[holding.tag] }), return: returnFor(holding.returns, held.currency, run) })),
        })),
        ...(all.length > allowed && { notListed: `and ${run.count(all.length - allowed)} more` }),
        ...(notes.length && { note: notes.join(' ') }),
      },
      links: [],
      used: { holding: all.map((holding) => holding.id) },
      asVisibleToYou: held.asVisibleToYou,
      notes,
    }
  },
})

/** Finance's part of Ask: its tools, and Accounts, Transactions, Bills and Holdings to ask about (ASK-2). */
export const asking = (core: Core): Asking<Tables> => ({
  tools: [accountsTool(core), spendingSummary(core), listTransactions, netWorth(core), billsTool, holdingsTool(core), spendingAnomalies(core), explainCardCycle(core)],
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
    bill: async (id, run) => {
      const bill = await run.read
        .selectFrom('bill')
        .innerJoin('account', 'account.id', 'bill.account_id')
        .select(['bill.id', 'bill.name', 'bill.every', 'bill.every_days', 'bill.expected_minor', 'account.id as account_id', 'account.name as account_name', 'account.currency'])
        .where('bill.id', '=', id)
        .where('account.proposed_for', 'is', null)
        .executeTakeFirst()
      if (!bill) return undefined
      const every = bill.every === 'days' ? `every ${run.count(bill.every_days ?? 1)} days` : `each ${bill.every}`
      return {
        text: `the Bill "${run.label(bill.name)}" on the Account "${run.label(bill.account_name)}", expecting ${run.amount(bill.expected_minor, bill.currency)} ${every}.`,
        link: { table: 'bill', id: bill.id, title: bill.name, path: '/bills' },
        used: { account: [bill.account_id], bill: [bill.id] },
      }
    },
    holding: async (id, run) => {
      const holding = await run.read
        .selectFrom('holding')
        .innerJoin('holding_set', 'holding_set.id', 'holding.set_id')
        .innerJoin('account', 'account.id', 'holding_set.account_id')
        .innerJoin('instrument', 'instrument.id', 'holding.instrument_id')
        .select(['holding.id', 'instrument.name', 'instrument.asset_class', 'account.id as account_id', 'account.name as account_name'])
        .where('holding.id', '=', id)
        .where('account.proposed_for', 'is', null)
        .executeTakeFirst()
      return (
        holding && {
          text: `the Holding "${run.label(holding.name)}", ${holding.asset_class}, in the Account "${run.label(holding.account_name)}".`,
          link: { table: 'holding', id: holding.id, title: holding.name, path: '/investments' },
          used: { account: [holding.account_id], holding: [holding.id] },
        }
      )
    },
  },
})
