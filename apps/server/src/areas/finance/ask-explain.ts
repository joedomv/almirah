import type { Core, ToolRun } from '../../core/core.ts'
import { accountPath, isDay, MAX_GROUPS, payeeOf, scopeInput, transactionTitle, unknownInputs, type FinanceTool } from './ask-common.ts'
import { billsOf } from './bill-routes.ts'
import { categoryName } from './catalogue.ts'
import { addDays } from './prices/days.ts'
import { ratesOf } from './prices/valuation.ts'
import type { Tables } from './schema/tables.ts'
import { converted, spentIn, totalled, type SpentRow } from './spending.ts'

// Finance's two explanation tools (ASK-5, ADR 0006): what is unusual in spending, and why a card's Cycle is high. Each
// explains with figures worked out here, by rules in code with their thresholds stated in the result, never the model's
// judgement. Spending is Spending's own (`spentIn`, `totalled`): no total is worked out a second way.

/** The anomaly rule (ASK-5): a Category's month is far from its median when it is this far off, in both senses. */
const ANOMALY_PERCENT = 50
/** The floor, in rupees whatever the Home currency, converted at the day's rate (review finding 9). */
const ANOMALY_MINOR_INR = 1_000_00
/** How many months before the asked one make the median, and how many of them must have any Transactions. */
const BASELINE_MONTHS = 6
const HISTORY_MONTHS = 3
/** The most Payees named behind each anomaly. */
const PAYEES_BEHIND = 5

/** True when a month's spending is at least ANOMALY_PERCENT above or below its median and at least `floor` from it. */
export const anomalous = (spentMinor: number, medianMinor: number, floor = ANOMALY_MINOR_INR) => {
  const off = Math.abs(spentMinor - medianMinor)
  return off >= floor && off * 100 >= ANOMALY_PERCENT * Math.abs(medianMinor)
}

/** The median of some amounts in minor units; halves of a unit round away from zero. */
export function median(amounts: readonly number[]): number {
  const sorted = [...amounts].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  if (sorted.length % 2) return sorted[mid]!
  const sum = sorted[mid - 1]! + sorted[mid]!
  return Math.sign(sum) * Math.round(Math.abs(sum) / 2)
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/
/** `YYYY-MM` plus `n` months. */
const monthAfter = (month: string, n: number) => {
  const at = new Date(`${month}-01T00:00:00Z`)
  at.setUTCMonth(at.getUTCMonth() + n)
  return at.toISOString().slice(0, 7)
}
const lastDay = (month: string) => addDays(`${monthAfter(month, 1)}-01`, -1)

type Rates = Parameters<typeof totalled>[2]
/** Spending in `rows`, in the Home currency (`totalled`), summed by `key`, a record's id (review finding 10). */
function summed(rows: readonly SpentRow[], key: (row: SpentRow) => string, home: string, rates: Rates) {
  const total = totalled(rows.map((row) => ({ amountMinor: row.amount_minor, currency: row.currency, date: row.on_date, group: { id: key(row), name: '' } })), home, rates)
  return new Map(total.groups.map((group) => [group.id!, group.amountMinor]))
}

/** Review finding 6: what `rows` hold with no rate for its day, and the words for the totals it is missing from. */
const INCOMPLETE = 'Some amounts have no exchange rate for their day, so they are left out of these totals: see notConverted.'
function unconverted(rows: readonly SpentRow[], home: string, rates: Rates, run: ToolRun<Tables>) {
  const left = totalled(rows.map((row) => ({ amountMinor: row.amount_minor, currency: row.currency, date: row.on_date, group: { id: null, name: '' } })), home, rates).unconverted
  return left.length ? { notConverted: left.map((item) => run.amount(item.amountMinor, item.currency)), incomplete: INCOMPLETE } : {}
}

/** A Category and a Category-and-Payee by record, as Spending groups them; and their names, as the model is sent them. */
const categoryKey = (row: SpentRow) => row.category_id ?? ''
const payeeKey = (row: SpentRow) => `${row.category_id ?? ''}|${row.payee_id ?? ''}`
const categoryOf = (row: SpentRow, run: ToolRun<Tables>) => (row.category_id && row.category_name ? run.label(categoryName(row.group_name, row.category_name)) : 'Uncategorised')
const payeeNameOf = (row: SpentRow, run: ToolRun<Tables>) => payeeOf(row, run) ?? 'No Payee'

/** ASK-5: Categories far from their six-month median for a month, and the Payees behind each. */
export const spendingAnomalies = (core: Core): FinanceTool => ({
  name: 'spending_anomalies',
  description: `Unusual spending in one whole month: each Category's spending against its median month of the ${BASELINE_MONTHS} before (months before any Transaction do not count, and at least ${HISTORY_MONTHS} must have some). A Category is an anomaly when it is at least ${ANOMALY_PERCENT}% above or below that median and at least ₹1,000 (in the Home currency at the day's rate) away from it; the result states the rule, and the answer must too. Each anomaly names the Payees behind it, largest difference first. The month is last month unless given. Scope is the Spender.`,
  inputSchema: { type: 'object', properties: { scope: scopeInput, month: { type: 'string', description: 'A whole month before this one, YYYY-MM.' } }, required: ['scope'], additionalProperties: false },
  async run(input, run) {
    const thisMonth = run.today.slice(0, 7)
    const { scope, month = monthAfter(thisMonth, -1), ...extra } = input
    const unknown = unknownInputs(extra)
    if (unknown) return { error: unknown }
    if (typeof month !== 'string' || !MONTH.test(month) || month >= thisMonth) return { error: 'month must be a whole month before this one, written YYYY-MM.' }
    const persons = run.persons(scope)
    if (typeof persons === 'string') return { error: persons }

    const first = monthAfter(month, -BASELINE_MONTHS)
    const home = await core.homeCurrency()
    const rates = await ratesOf(run.read, home, lastDay(month))
    const inrRate = home === 'INR' ? '1' : rates('INR', lastDay(month))
    if (inrRate === null) return { error: 'No exchange rate from rupees to the Home currency is known for that month, so the ₹1,000 floor cannot be worked out.' }
    const floor = converted(ANOMALY_MINOR_INR, inrRate)
    const rows = await spentIn(run.read, { from: `${first}-01`, to: lastDay(month), persons: persons?.join(',') })
    // Review finding 9: a month before the first Transaction the Viewer sees is no history, not a month of nothing spent.
    const earliest = (await run.read.selectFrom('transaction').innerJoin('account', 'account.id', 'transaction.account_id').select((eb) => eb.fn.min('transaction.on_date').as('day')).where('account.proposed_for', 'is', null).executeTakeFirst())?.day ?? run.today
    const baselineMonths = Array.from({ length: BASELINE_MONTHS }, (_, i) => monthAfter(first, i)).filter((m) => lastDay(m) >= earliest)
    const rule = `A Category is an anomaly when its spending in the month is at least ${run.percent(ANOMALY_PERCENT)} above or below its median month of the six before, and differs from that median by at least ${run.amount(ANOMALY_MINOR_INR, 'INR')}${home === 'INR' ? '' : ` (${run.amount(floor, home)})`}.`

    const names = new Map<string, SpentRow>()
    for (const row of rows) names.set(categoryKey(row), row).set(payeeKey(row), row)
    const inMonth = (m: string) => rows.filter((row) => row.on_date.startsWith(m))
    const byMonth = (m: string) => ({ categories: summed(inMonth(m), categoryKey, home, rates), payees: summed(inMonth(m), payeeKey, home, rates) })
    const asked = byMonth(month)
    const baseline = baselineMonths.map(byMonth)
    const compared = (key: string, of: 'categories' | 'payees') => {
      const spent = asked[of].get(key) ?? 0
      const usual = median(baseline.map((m) => m[of].get(key) ?? 0))
      return { key, spent, usual, difference: spent - usual }
    }
    const categories = [...new Set([asked, ...baseline].flatMap((m) => [...m.categories.keys()]))]
    const payeesBehind = (category: string) =>
      [...new Set([asked, ...baseline].flatMap((m) => [...m.payees.keys()]))]
        .filter((key) => key.startsWith(`${category}|`))
        .map((key) => compared(key, 'payees'))
        .filter((p) => p.difference !== 0)
        .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || a.key.localeCompare(b.key))
        .slice(0, PAYEES_BEHIND)
    const anomalies =
      baseline.length < HISTORY_MONTHS
        ? `not known: fewer than ${run.count(HISTORY_MONTHS)} of the ${BASELINE_MONTHS} months before have any Transactions to compare with`
        : categories
            .map((key) => compared(key, 'categories'))
            .filter((c) => anomalous(c.spent, c.usual, floor))
            .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || a.key.localeCompare(b.key))
            .map((a) => ({
              category: categoryOf(names.get(a.key)!, run),
              spent: run.amount(a.spent, home),
              median: run.amount(a.usual, home),
              difference: run.amount(a.difference, home),
              ...(a.usual > 0 && { change: run.percent((a.difference * 100) / a.usual) }),
              payees: payeesBehind(a.key).map((p) => ({ payee: payeeNameOf(names.get(p.key)!, run), spent: run.amount(p.spent, home), median: run.amount(p.usual, home), difference: run.amount(p.difference, home) })),
            }))
    const missing = unconverted(rows, home, rates, run)
    const accounts = new Map(rows.map((row) => [row.account_id, row.account_name]))
    return {
      result: {
        month,
        from: run.date(`${month}-01`),
        to: run.date(lastDay(month)),
        comparedWith: { from: run.date(`${first}-01`), to: run.date(lastDay(monthAfter(month, -1))), monthsWithHistory: run.count(baseline.length) },
        rule,
        categoriesChecked: run.count(categories.length),
        anomalies,
        ...missing,
      },
      links: [...accounts].map(([id, name]) => ({ table: 'account', id, title: name, path: accountPath(id) })),
      used: { account: [...accounts.keys()], transaction: rows.map((row) => row.id) },
      asVisibleToYou: await run.read.hidesAny('account'),
      // The rule is in every answer, whether or not the model says it (review finding 9).
      notes: [rule, ...(missing.incomplete ? [INCOMPLETE] : [])],
    }
  },
})

/** How many earlier Cycles make a card's average Cycle; how many Transactions are named as the Cycle's largest. */
const AVERAGE_CYCLES = 6
const LARGEST = 5

/** `sum / n` in whole minor units, halves away from zero. */
const averageOf = (sum: number, n: number) => Math.sign(sum) * Math.round(Math.abs(sum) / n)

/**
 * The days a card's Cycle due on `dueOn` bills for: the period of the card's statement closing in the calendar month before
 * the due date's, when one was read; else that whole month (review finding 5).
 */
export function periodOf(dueOn: string, statements: readonly { id?: string; from_date: string; to_date: string }[]) {
  const month = monthAfter(dueOn.slice(0, 7), -1)
  const [from, to] = [`${month}-01`, lastDay(month)]
  const statement = statements.filter((s) => s.to_date >= from && s.to_date <= to).sort((a, b) => b.to_date.localeCompare(a.to_date))[0]
  return statement ? { from: statement.from_date, to: statement.to_date, period: 'its statement', ...(statement.id && { statement: statement.id }) } : { from, to, period: 'the month before its due date' }
}

/** ASK-5: one card statement Cycle against that card's average Cycle, by Category, with its largest Transactions. */
export const explainCardCycle = (core: Core): FinanceTool => ({
  name: 'explain_card_cycle',
  description: `Why a credit card's bill is what it is: one Cycle of the card's Bill (the latest that is not upcoming, unless dueOn is given) against the card's average Cycle over the ${AVERAGE_CYCLES} before it, by Category, with the Cycle's largest Transactions. A Cycle's spending is the card's Transactions in the period of its statement, or the month before its due date when no statement was read. card is its name as results give it; it may be left out when there is one card. Scope is the Spender.`,
  inputSchema: { type: 'object', properties: { scope: scopeInput, card: { type: 'string' }, dueOn: { type: 'string', description: "The Cycle's due date, YYYY-MM-DD." } }, required: ['scope'], additionalProperties: false },
  async run(input, run) {
    const { scope, card, dueOn, ...extra } = input
    const unknown = unknownInputs(extra)
    if (unknown) return { error: unknown }
    if (card !== undefined && typeof card !== 'string') return { error: 'card must be a name.' }
    if (dueOn !== undefined && !isDay(dueOn)) return { error: 'dueOn must be a day, written YYYY-MM-DD.' }
    const persons = run.persons(scope)
    if (typeof persons === 'string') return { error: persons }

    const cards = (await run.read.selectFrom('account').select(['id', 'name']).where('kind', '=', 'credit_card').where('proposed_for', 'is', null).orderBy('name').orderBy('id').execute()).map((row) => ({ ...row, label: run.label(row.name) }))
    const chosen = card === undefined ? (cards.length === 1 ? cards[0] : undefined) : cards.find((one) => one.label === card)
    if (!chosen) return { error: cards.length ? `card must be one of: ${cards.map((one) => one.label).join(', ')}.` : 'There is no credit card to explain.' }
    const bill = (await billsOf(run.read, run.today)).find((one) => one.accountId === chosen.id && one.kind === 'card')
    if (!bill || bill.cycles.length === 0) return { error: 'That card has no Bill with Cycles yet.' }
    const cycles = [...bill.cycles].sort((a, b) => a.dueOn.localeCompare(b.dueOn))
    const cycle = dueOn === undefined ? cycles.filter((c) => c.status !== 'upcoming').at(-1) : cycles.find((c) => c.dueOn === dueOn)
    if (!cycle) return { error: dueOn === undefined ? 'That card has no Cycle that is due yet.' : `That card has no Cycle due on ${dueOn}.` }
    const earlier = cycles.filter((c) => c.dueOn < cycle.dueOn).slice(-AVERAGE_CYCLES)

    const statements = await run.read.selectFrom('statement').select(['id', 'from_date', 'to_date']).where('account_id', '=', chosen.id).execute()
    const period = periodOf(cycle.dueOn, statements)
    const periods = earlier.map((c) => periodOf(c.dueOn, statements))
    const home = await core.homeCurrency()
    const rows = (await spentIn(run.read, { from: [period, ...periods].map((p) => p.from).sort()[0]!, to: period.to, persons: persons?.join(',') })).filter((row) => row.account_id === chosen.id)
    const rates = await ratesOf(run.read, home, period.to)
    const inPeriod = (p: { from: string; to: string }) => rows.filter((row) => row.on_date >= p.from && row.on_date <= p.to)
    const byCategory = (p: { from: string; to: string }) => summed(inPeriod(p), categoryKey, home, rates)
    const sum = (amounts: Map<string, number>) => [...amounts.values()].reduce((a, b) => a + b, 0)
    const names = new Map(rows.map((row) => [categoryKey(row), categoryOf(row, run)]))

    const current = inPeriod(period)
    const now = byCategory(period)
    const before = periods.map(byCategory)
    const spent = sum(now)
    const average = before.length ? averageOf(before.reduce((total, m) => total + sum(m), 0), before.length) : undefined
    const categories = [...new Set([now, ...before].flatMap((m) => [...m.keys()]))]
      .map((key) => {
        const usual = before.length ? averageOf(before.reduce((total, m) => total + (m.get(key) ?? 0), 0), before.length) : 0
        return { category: names.get(key)!, spent: now.get(key) ?? 0, usual, difference: (now.get(key) ?? 0) - usual }
      })
      .sort((a, b) => b.difference - a.difference || a.category.localeCompare(b.category))
    const largest = [...current].sort((a, b) => b.amount_minor - a.amount_minor || a.on_date.localeCompare(b.on_date)).slice(0, LARGEST)
    const missing = unconverted([current, ...periods.map(inPeriod)].flat(), home, rates, run)
    return {
      result: {
        card: chosen.label,
        // The whole card's bill is the Almirah scope's; a Person scope explains their own spending only (review finding 7).
        cycle: { dueOn: run.date(cycle.dueOn), status: cycle.status, ...(persons === undefined ? { billed: run.amount(cycle.expectedMinor, bill.currency) } : { scopedTo: 'the spending of the people in scope only' }), from: run.date(period.from), to: run.date(period.to), period: period.period },
        spent: run.amount(spent, home),
        average: average === undefined ? 'not known: the card has no earlier Cycle' : { cycles: run.count(before.length), spent: run.amount(average, home) },
        ...(average !== undefined && { difference: run.amount(spent - average, home) }),
        categories: categories.slice(0, MAX_GROUPS).map((c) => ({ category: c.category, spent: run.amount(c.spent, home), average: run.amount(c.usual, home), difference: run.amount(c.difference, home) })),
        largest: largest.map((row) => ({ date: run.date(row.on_date), amount: run.amount(row.amount_minor, row.currency), payee: payeeNameOf(row, run), category: categoryOf(row, run) })),
        ...missing,
      },
      links: [
        { table: 'bill', id: bill.id, title: bill.name, path: '/bills' },
        { table: 'account', id: chosen.id, title: chosen.name, path: accountPath(chosen.id) },
        ...largest.map((row) => ({ table: 'transaction', id: row.id, title: transactionTitle(row), path: accountPath(chosen.id, row.id) })),
      ],
      notes: missing.incomplete ? [INCOMPLETE] : [],
      used: { bill: [bill.id], cycle: [cycle.id, ...earlier.map((c) => c.id)], account: [chosen.id], transaction: rows.map((row) => row.id), statement: [period, ...periods].flatMap((p) => (p.statement ? [p.statement] : [])) },
      asVisibleToYou: await run.read.hidesAny('account'),
    }
  },
})
