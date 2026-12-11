import { minorOf, seed, type Seed } from './synthetic.ts'

// The eval's expected figures, worked out from the seed by plain code of its own (review finding 12): an oracle that shares
// nothing with the tools it checks, so a question's figures follow the file when the file is edited. `questions.json`
// names them as tokens, such as `{worth:asha}`; `resolved()` writes each as the Member reads it ("₹2,16,127.36").

const DEBTS = ['credit_card', 'loan', 'overdraft_loan']

/** A Transaction of the seed, as code reads the file. */
interface Row {
  date: string
  account: string
  minor: number
  credit: boolean
  payee?: string
  category?: string
  transfer: boolean
}

const monthAfter = (month: string, n: number) => {
  const at = new Date(`${month}-01T00:00:00Z`)
  at.setUTCMonth(at.getUTCMonth() + n)
  return at.toISOString().slice(0, 7)
}
const lastDay = (month: string) => new Date(Date.parse(`${monthAfter(month, 1)}-01T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
const roundedHalf = (n: number) => Math.sign(n) * Math.round(Math.abs(n))

/** Rupees in Indian grouping, as Ask writes them. */
export const rupees = (minor: number) => `${minor < 0 ? '-' : ''}₹${new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(minor) / 100)}`

export function oracle(data: Seed = seed) {
  const rows: Row[] = [
    ...data.monthly.flatMap((line) => line.amounts.map((amount, i) => ({ date: `${monthAfter(line.from, i)}-${String(line.day).padStart(2, '0')}`, account: line.account, minor: minorOf(amount), credit: 'direction' in line && line.direction === 'credit', payee: line.payee, category: line.category, transfer: false }))),
    ...data.transactions.map((t) => ({ date: t.date, account: t.account, minor: minorOf(t.amount), credit: false, payee: t.payee, category: t.category, transfer: false })),
    ...data.transfers.flatMap((t) => [
      { date: t.date, account: t.from, minor: minorOf(t.amount), credit: false, transfer: true },
      { date: t.date, account: t.to, minor: minorOf(t.amount), credit: true, transfer: true },
    ]),
  ]
  const account = (key: string) => data.accounts.find((one) => one.key === key) ?? fail(`No account ${key}`)
  /** What a Person sees: every Account but another's Private one. */
  const sees = (viewer: string, key: string) => !('private' in account(key) && account(key).private === true) || account(key).owner === viewer
  /** A period: a month `YYYY-MM`, or `FROM..TO` months or days. */
  const period = (written: string) => {
    const [from = '', to = from] = written.split('..')
    return { from: from.length === 7 ? `${from}-01` : from, to: to.length === 7 ? lastDay(to) : to }
  }

  /** Spending: debits that are no Transfer, on what the viewer sees; `*` matches anything; a Category key matches its group's too. */
  const spend = (viewer: string, written: string, category = '*', payee = '*', spender = '*') => {
    const { from, to } = period(written)
    return rows
      .filter((row) => !row.credit && !row.transfer && sees(viewer, row.account) && row.date >= from && row.date <= to)
      .filter((row) => category === '*' || row.category === category || row.category?.startsWith(`${category}.`))
      .filter((row) => payee === '*' || row.payee === payee)
      .filter((row) => spender === '*' || account(row.account).owner === spender)
      .reduce((sum, row) => sum + row.minor, 0)
  }
  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b)
    const mid = sorted.length >> 1
    return sorted.length % 2 ? sorted[mid]! : roundedHalf((sorted[mid - 1]! + sorted[mid]!) / 2)
  }
  const cards = data.bills.filter((bill) => bill.kind === 'card')
  /** A card Cycle's spending: the card's in the statement closing the month before its due date. */
  const cycle = (due: string) => {
    const card = cards.find((bill) => bill.cycles.some(([day]) => day === due)) ?? fail(`No card Cycle due ${due}`)
    const month = monthAfter(due.slice(0, 7), -1)
    const statement = data.statements.find((s) => s.account === card.account && s.to.startsWith(month)) ?? fail(`No statement for ${due}`)
    return rows.filter((row) => row.account === card.account && !row.credit && !row.transfer && row.date >= statement.from && row.date <= statement.to).reduce((sum, row) => sum + row.minor, 0)
  }
  const holding = (h: Seed['holdings'][number]) => ('price' in h && h.price ? roundedHalf(Number(h.units) * Number(h.price[1]) * 100) : minorOf(h.value))
  const value = (key: string) => {
    const held = data.holdings.filter((h) => h.account === key)
    const a = account(key)
    if (held.length) return held.reduce((sum, h) => sum + holding(h), 0)
    return (a.balance ? minorOf(a.balance[1]!) : 0) * (DEBTS.includes(a.kind) ? -1 : 1)
  }
  const figures: Record<string, (...args: string[]) => number> = {
    spend: (viewer = '', written = '', category, payee, spender) => spend(viewer, written, category, payee, spender),
    median: (viewer = '', month = '', category = '*') => median(Array.from({ length: 6 }, (_, i) => spend(viewer, monthAfter(month, i - 6), category))),
    cycle: (due = '') => cycle(due),
    average: (due = '') => {
      const dues = cards.flatMap((bill) => bill.cycles.map(([day = '']) => day)).filter((day) => day < due).sort().slice(-6)
      return roundedHalf(dues.reduce((sum, day) => sum + cycle(day), 0) / dues.length)
    },
    worth: (viewer = '') => data.accounts.filter((a) => sees(viewer, a.key)).reduce((sum, a) => sum + value(a.key), 0),
    account: (key = '') => value(key),
    holding: (isin = '') => holding(data.holdings.find((h) => h.isin === isin) ?? fail(`No Holding ${isin}`)),
    holdings: (viewer = '') => data.holdings.filter((h) => sees(viewer, h.account)).reduce((sum, h) => sum + holding(h), 0),
    txn: (date = '', payee = '') => (rows.find((row) => row.date === date && row.payee === payee) ?? fail(`No Transaction ${date} ${payee}`)).minor,
    bill: (name = '', due = '') => minorOf(((data.bills.find((bill) => bill.name === name) ?? fail(`No Bill ${name}`)).cycles.find(([day]) => day === due) ?? fail(`No Cycle ${due}`))[1]!),
  }
  /** `text` with each `{kind:args}` token written as rupees. */
  return (text: string) =>
    text.replace(/\{(\w+):([^}]*)\}/g, (_, kind: string, args: string) => {
      const figure = figures[kind] ?? fail(`No figure of kind ${kind}`)
      return rupees(figure(...args.split(':')))
    })
}

const fail = (message: string): never => {
  throw new Error(message)
}
