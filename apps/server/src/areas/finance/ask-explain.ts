import type { Core, ToolRun } from '../../core/core.ts'
import { accountPath, payeeOf, scopeInput, unknownInputs, type FinanceTool } from './ask-common.ts'
import { categoryName } from './catalogue.ts'
import { addDays } from './prices/days.ts'
import { ratesOf } from './prices/valuation.ts'
import type { Tables } from './schema/tables.ts'
import { spentIn, totalled, type SpentRow } from './spending.ts'

// Finance's two explanation tools (ASK-5, ADR 0006): what is unusual in spending, and why a card's Cycle is high. Each
// explains with figures worked out here, by rules in code with their thresholds stated in the result, never the model's
// judgement. Spending is Spending's own (`spentIn`, `totalled`): no total is worked out a second way.

/** The anomaly rule (ASK-5): a Category's month is far from its median when it is this far off, in both senses. */
const ANOMALY_PERCENT = 50
const ANOMALY_MINOR = 1_000_00
/** How many months before the asked one make the median. */
const BASELINE_MONTHS = 6
/** The most Payees named behind each anomaly. */
const PAYEES_BEHIND = 5

/** True when a month's spending is at least ANOMALY_PERCENT above or below its median and at least ANOMALY_MINOR from it. */
export const anomalous = (spentMinor: number, medianMinor: number) => {
  const off = Math.abs(spentMinor - medianMinor)
  return off >= ANOMALY_MINOR && off * 100 >= ANOMALY_PERCENT * Math.abs(medianMinor)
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

/** Each row's Category and Payee as the model is sent them, and its amount in the Home currency, by key. */
type Keyed = { category: string; payee: string | null }

/** Spending in `rows`, in the Home currency (`totalled`), summed by `key`; foreign amounts with no rate are left out. */
function summed(rows: readonly SpentRow[], key: (row: SpentRow) => string, home: string, rates: Parameters<typeof totalled>[2]) {
  const total = totalled(rows.map((row) => ({ amountMinor: row.amount_minor, currency: row.currency, date: row.on_date, group: { id: key(row), name: key(row) } })), home, rates)
  return new Map(total.groups.map((group) => [group.id!, group.amountMinor]))
}

const categoryOf = (row: SpentRow, run: ToolRun<Tables>) => (row.category_id && row.category_name ? run.label(categoryName(row.group_name, row.category_name)) : 'Uncategorised')
const payeeNameOf = (row: SpentRow, run: ToolRun<Tables>) => payeeOf(row, run) ?? 'No Payee'

/** ASK-5: Categories far from their six-month median for a month, and the Payees behind each. */
export const spendingAnomalies = (core: Core): FinanceTool => ({
  name: 'spending_anomalies',
  description: `Unusual spending in one whole month: each Category's spending against its median month of the ${BASELINE_MONTHS} before. A Category is an anomaly when it is at least ${ANOMALY_PERCENT}% above or below that median and at least 1,000 in the Home currency away from it; the result states the rule. Each anomaly names the Payees behind it, largest difference first. The month is last month unless given. Scope is the Spender.`,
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
    const rows = await spentIn(run.read, { from: `${first}-01`, to: lastDay(month), persons: persons?.join(',') })
    const keyed = new Map<string, Keyed>()
    const keyOf = (row: SpentRow, withPayee: boolean) => {
      const names = { category: categoryOf(row, run), payee: withPayee ? payeeNameOf(row, run) : null }
      const key = JSON.stringify(names)
      keyed.set(key, names)
      return key
    }
    // Each month's spending by Category, and by Category and Payee: the asked month last.
    const months = Array.from({ length: BASELINE_MONTHS + 1 }, (_, i) => monthAfter(first, i))
    const byMonth = months.map((m) => {
      const inMonth = rows.filter((row) => row.on_date.startsWith(m))
      return { categories: summed(inMonth, (row) => keyOf(row, false), home, rates), payees: summed(inMonth, (row) => keyOf(row, true), home, rates) }
    })
    const asked = byMonth.at(-1)!
    const baseline = byMonth.slice(0, -1)
    const compared = (key: string, of: 'categories' | 'payees') => {
      const spent = asked[of].get(key) ?? 0
      const usual = median(baseline.map((m) => m[of].get(key) ?? 0))
      return { key, spent, usual, difference: spent - usual }
    }
    const categories = [...new Set(byMonth.flatMap((m) => [...m.categories.keys()]))]
    const anomalies = categories
      .map((key) => compared(key, 'categories'))
      .filter((c) => anomalous(c.spent, c.usual))
      .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || a.key.localeCompare(b.key))
    const payeesBehind = (category: string) =>
      [...new Set(byMonth.flatMap((m) => [...m.payees.keys()]))]
        .filter((key) => keyed.get(key)!.category === keyed.get(category)!.category)
        .map((key) => compared(key, 'payees'))
        .filter((p) => p.difference !== 0)
        .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || a.key.localeCompare(b.key))
        .slice(0, PAYEES_BEHIND)
    const accounts = new Map(rows.map((row) => [row.account_id, row.account_name]))
    return {
      result: {
        month,
        from: run.date(`${month}-01`),
        to: run.date(lastDay(month)),
        comparedWith: { from: run.date(`${first}-01`), to: run.date(lastDay(monthAfter(month, -1))) },
        rule: `A Category is an anomaly when its spending in the month is at least ${run.percent(ANOMALY_PERCENT)} above or below its median month of the six before, and differs from that median by at least ${run.amount(ANOMALY_MINOR, home)}.`,
        categoriesChecked: run.count(categories.length),
        anomalies: anomalies.map((a) => ({
          category: keyed.get(a.key)!.category,
          spent: run.amount(a.spent, home),
          median: run.amount(a.usual, home),
          difference: run.amount(a.difference, home),
          ...(a.usual > 0 && { change: run.percent((a.difference * 100) / a.usual) }),
          payees: payeesBehind(a.key).map((p) => ({ payee: keyed.get(p.key)!.payee, spent: run.amount(p.spent, home), median: run.amount(p.usual, home), difference: run.amount(p.difference, home) })),
        })),
      },
      links: [...accounts].map(([id, name]) => ({ table: 'account', id, title: name, path: accountPath(id) })),
      used: { account: [...accounts.keys()], transaction: rows.map((row) => row.id) },
      asVisibleToYou: await run.read.hidesAny('account'),
    }
  },
})
