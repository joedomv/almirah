import type { Placed } from '../../../core/core.ts'
import { dated } from '../parsers/alert.ts'
import { countOf, lastFour, linesOf, pageWith, rowsOf, textIn, totalOf, valuesUnder, wordIn, type Line } from './layout.ts'
import type { Statement, StatementRule } from './statement.ts'

// HDFC Bank's combined email statement, its savings account pages: the layout and wording seen 2026-12-11. Every name,
// number, amount, date and narration in the fixture is made up.
// IFSCs: HDFC0000000 is HDFC's prefix with a branch part no branch has; MADE0000000 is a made-up bank code. UPI
// handles are at the made-up provider @madeup.

const HEADER = ['Txn Date', 'Narration', 'Withdrawals', 'Deposits', 'Closing Balance']

/** A made-up row: the narration's lines, the amount, and whether it was paid out. */
type Made = { date: string; narration: string[]; minor: number; out: boolean }

const amount = (minor: number) => `${Math.floor(minor / 100).toLocaleString('en-IN')}.${String(minor % 100).padStart(2, '0')}`

/** The page's top: the account's details and its opening balance, as each page repeats them. */
const top = (account: string, from: string, to: string, opening: number): Placed[] => [
  { x: 38, y: 753, text: 'MR RAVI EXAMPLE' },
  { x: 38, y: 725, text: 'Account Number' },
  { x: 109, y: 725, text: `: ${account}` },
  { x: 38, y: 674, text: 'Account Type' },
  { x: 109, y: 675, text: ': SAVINGS - REGULAR (100)' },
  { x: 38, y: 659, text: 'Statement From' },
  { x: 109, y: 658, text: `: ${from} To ${to}` },
  { x: 38, y: 644, text: 'Currency' },
  { x: 109, y: 644, text: ': INR' },
  { x: 306, y: 629, text: 'RTGS/NEFT IFSC' },
  { x: 376, y: 629, text: ': HDFC0000000' },
  { x: 242, y: 591, text: 'Savings Account Details' },
  { x: 38, y: 569, text: 'Opening Balance' },
  { x: 110, y: 570, text: `: ${amount(opening)}` },
  { x: 55, y: 528, text: 'Txn Date' },
  { x: 176, y: 528, text: 'Narration' },
  { x: 296, y: 528, text: 'Withdrawals' },
  { x: 386, y: 528, text: 'Deposits' },
  { x: 473, y: 528, text: 'Closing Balance' },
]

/** A made-up statement over pages of `perPage` rows; HDFC prints both amounts, 0.00 in the column not used. For tests too. */
export function madeUpHdfcStatement(account: string, from: string, to: string, opening: number, rows: Made[], perPage: number): Placed[][] {
  const pages: Placed[][] = []
  let balance = opening
  let [paidOut, paidIn] = [0, 0]
  rows.forEach((row, i) => {
    if (i % perPage === 0) pages.push(top(account, from, to, opening))
    const page = pages.at(-1)!
    const y = 515 - (i % perPage) * 40
    balance += row.out ? -row.minor : row.minor
    if (row.out) paidOut += row.minor
    else paidIn += row.minor
    page.push({ x: 52, y, text: row.date }, { right: 358, y, text: row.out ? amount(row.minor) : '0.00' }, { right: 443, y, text: row.out ? '0.00' : amount(row.minor) }, { right: 561, y, text: amount(balance) })
    row.narration.forEach((text, n) => page.push({ x: 111, y: y - 9 * n, text }))
  })
  pages.at(-1)!.push(
    { x: 42, y: 349, text: 'SUMMARY' },
    { x: 127, y: 326, text: 'Opening Balance' },
    { x: 227, y: 326, text: 'Debit Amount' },
    { x: 319, y: 326, text: 'Credit Amount' },
    { x: 448, y: 326, text: 'Closing Balance' },
    { x: 133, y: 308, text: amount(opening) },
    { x: 243, y: 308, text: amount(paidOut) },
    { x: 338, y: 308, text: amount(paidIn) },
    { x: 446, y: 308, text: amount(balance) },
    { x: 227, y: 285, text: 'Debit Count' },
    { x: 319, y: 285, text: 'Credit Count' },
    { x: 243, y: 271, text: String(rows.filter((r) => r.out).length) },
    { x: 338, y: 271, text: String(rows.filter((r) => !r.out).length) },
  )
  return pages
}

const dayOf = (text: string) => {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text)
  return match ? dated(match[1]!, match[2]!, match[3]!) : null
}

/** The value printed after a title on the same line, as `: value`. */
const after = (lines: readonly Line[], title: string) => {
  for (const line of lines) {
    const at = line.words.findIndex((word) => word.text === title)
    if (at >= 0) return line.words[at + 1]?.text.replace(/^:\s*/, '')
  }
  return undefined
}

/** HDFC Bank's savings account pages of its combined statement. Its password is the Customer ID. */
export const hdfcSavings: StatementRule = {
  id: 'hdfc.savings-statement',
  kind: 'finance.statement.hdfc.savings',
  recognise: [/^Txn Date Narration Withdrawals Deposits Closing Balance$/m, /\bHDFC0\d{6}\b/],
  read(pages): Statement | string {
    const lines = pages.flatMap((page) => linesOf(page))
    // shortcut: one savings account per combined statement, the only kind seen; one with more is refused, to be read when one is supplied.
    const accounts = new Set(lines.filter((line) => wordIn(line, 'Account Number')).map((line) => after([line], 'Account Number')))
    if (accounts.size !== 1) return 'It names no account, or more than one.'
    const identifier = lastFour([...accounts][0] ?? '')
    const period = /^(\d{2}\/\d{2}\/\d{4}) To (\d{2}\/\d{2}\/\d{4})$/.exec(after(lines, 'Statement From') ?? '')
    const [from, to] = [dayOf(period?.[1] ?? ''), dayOf(period?.[2] ?? '')]
    const summary = valuesUnder(lines, ['Opening Balance', 'Debit Amount', 'Credit Amount', 'Closing Balance'])
    if (!identifier || !from || !to || !summary) return 'Its account, period or summary could not be read.'
    const rows = []
    const table = rowsOf(pages, { header: HEADER, money: ['Withdrawals', 'Deposits', 'Closing Balance'], date: /^\d{2}\/\d{2}\/\d{4}$/, align: 'top', end: /^SUMMARY$/ })
    for (const row of table.rows) {
      const paid = row.amounts.filter((a) => a.column !== 'Closing Balance' && a.minor > 0)
      const date = dayOf(row.date.text)
      if (paid.length !== 1 || !date) return `Page ${row.page}: a row has no date, or not exactly one amount.`
      const narration = textIn(row, 100, 290)
      rows.push({ date, direction: paid[0]!.column === 'Withdrawals' ? ('debit' as const) : ('credit' as const), amountMinor: paid[0]!.minor, description: narration.replace(/\s*Value Dt .*$/, '') || null, reference: /\bRef (\S+)$/.exec(narration)?.[1] ?? null })
    }
    // Checks beyond the closing balance: no dated line left unread, and the summary's printed totals and counts (review finding 10).
    if (table.unread) return `Page ${table.unread}: a dated line was not read as a row.`
    const differs = (title: string, what: string, printed: number, read: number) => (printed === read ? undefined : `Page ${pageWith(pages, title)}: the printed ${what} does not match the rows read.`)
    const counts = valuesUnder(lines, ['Debit Count', 'Credit Count'], countOf)
    const failed =
      differs('Debit Amount', 'debit total', summary[1]!, totalOf(rows, 'debit')) ??
      differs('Credit Amount', 'credit total', summary[2]!, totalOf(rows, 'credit')) ??
      (counts ? (differs('Debit Count', 'debit count', counts[0]!, rows.filter((row) => row.direction === 'debit').length) ?? differs('Credit Count', 'credit count', counts[1]!, rows.filter((row) => row.direction === 'credit').length)) : `Page ${pageWith(pages, 'Debit Amount')}: the printed counts could not be read.`)
    if (failed) return failed
    return { institution: 'HDFC Bank', identifier: { type: 'account', value: identifier }, accountKind: 'savings', currency: 'INR', from, to, openingMinor: summary[0]!, closingMinor: summary[3]!, rows }
  },
  fixtures: [
    {
      name: 'over two pages, with UPI, NEFT and salary rows',
      pages: madeUpHdfcStatement(
        '50100098765432',
        '01/11/2026',
        '30/11/2026',
        12_345_00,
        [
          { date: '02/11/2026', narration: ['UPI-MADE UP STORE-madeupstore@madeup-', 'MADE0000000-631200000101-Groceries', 'Value Dt 02/11/2026 Ref', '631200000101'], minor: 1_250_00, out: true },
          { date: '05/11/2026', narration: ['NEFT CR-MADE0000000-ASHA EXAMPLE', '-NETBANK-MUM-N309260000123-Rent share', 'Value Dt 05/11/2026'], minor: 20_000_00, out: false },
          { date: '09/11/2026', narration: ['UPI-RAVI EXAMPLE-ravi.example@madeup-', 'MADE0000000-631300000202-Tea', 'Value Dt 09/11/2026 Ref 631300000202'], minor: 40_00, out: true },
          { date: '28/11/2026', narration: ['SALARY NOV 2026 MADE-UP EMPLOYER LTD', 'Value Dt 28/11/2026'], minor: 85_000_50, out: false },
        ],
        3,
      ),
      read: {
        institution: 'HDFC Bank',
        identifier: { type: 'account', value: '5432' },
        accountKind: 'savings',
        currency: 'INR',
        from: '2026-11-01',
        to: '2026-11-30',
        openingMinor: 1_234_500,
        closingMinor: 11_605_550,
        rows: [
          { date: '2026-11-02', direction: 'debit', amountMinor: 125_000, description: 'UPI-MADE UP STORE-madeupstore@madeup- MADE0000000-631200000101-Groceries', reference: '631200000101' },
          { date: '2026-11-05', direction: 'credit', amountMinor: 2_000_000, description: 'NEFT CR-MADE0000000-ASHA EXAMPLE -NETBANK-MUM-N309260000123-Rent share', reference: null },
          { date: '2026-11-09', direction: 'debit', amountMinor: 4_000, description: 'UPI-RAVI EXAMPLE-ravi.example@madeup- MADE0000000-631300000202-Tea', reference: '631300000202' },
          { date: '2026-11-28', direction: 'credit', amountMinor: 8_500_050, description: 'SALARY NOV 2026 MADE-UP EMPLOYER LTD', reference: null },
        ],
      },
    },
  ],
}
