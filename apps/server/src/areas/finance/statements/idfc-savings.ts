import type { Placed } from '../../../core/core.ts'
import { dated } from '../parsers/alert.ts'
import { lastFour, linesOf, pageWith, rowsOf, textIn, totalOf, twelveDigits, valuesUnder } from './layout.ts'
import type { Statement, StatementRule } from './statement.ts'

// IDFC FIRST Bank's consolidated statement, its savings account: the layout and wording seen 2026-12-11. Every name,
// number, amount, date and detail in the fixture is made up.

const HEADER = ['Date and Time', 'Value Date', 'Transaction Details', 'Withdrawals', 'Deposits', 'Balance']
const SHORT_DATE = /^(\d{2}) ([A-Z][a-z]{2}) (\d{2})$/

type Made = { date: string; time: string; details: string[]; minor: number; out: boolean }

// IDFC groups amounts the Western way, and marks a balance CR.
const amount = (minor: number) => `${Math.floor(minor / 100).toLocaleString('en-US')}.${String(minor % 100).padStart(2, '0')}`

const top = (period: string): Placed[] => [
  { x: 163, y: 803, text: 'CONSOLIDATED STATEMENT' },
  { x: 163, y: 783, text: 'CUSTOMER ID' },
  { x: 280, y: 783, text: ': 1234567' },
  { x: 163, y: 769, text: 'STATEMENT PERIOD' },
  { x: 280, y: 769, text: `: ${period}` },
  { x: 69, y: 32, text: 'REGISTERED OFFICE: IDFC FIRST BANK LIMITED, Made-up House, No. 1, Made-up Street, Madeupnagar,' },
]
const tableHeader = (y: number): Placed[] => [
  { x: 57, y, text: 'Date and Time' },
  { x: 120, y, text: 'Value Date' },
  { x: 189, y, text: 'Transaction Details' },
  { x: 286, y, text: 'Ref/Cheque' },
  { x: 342, y, text: 'Withdrawals' },
  { x: 409, y, text: 'Deposits' },
  { x: 481, y, text: 'Balance' },
  { x: 302, y: y - 10, text: 'No.' },
  { x: 356, y: y - 10, text: '(INR)' },
  { x: 417, y: y - 10, text: '(INR)' },
  { x: 487, y: y - 10, text: '(INR)' },
]

/** A made-up statement: the summary and the first rows on page one, the rest on page two under the header again. */
function made(account: string, period: string, opening: number, rows: Made[], onFirst: number): Placed[][] {
  const closing = rows.reduce((balance, row) => balance + (row.out ? -row.minor : row.minor), opening)
  const sum = (out: boolean) => rows.filter((r) => r.out === out).reduce((total, r) => total + r.minor, 0)
  const first: Placed[] = [
    ...top(period),
    { x: 57, y: 719, text: 'Mr. Ravi Example' },
    { x: 53, y: 329, text: `SAVINGS ACCOUNT DETAILS FOR A/C : ${account}` },
    { x: 73, y: 319, text: 'Opening Balance' },
    { x: 169, y: 319, text: 'Number of' },
    { x: 227, y: 319, text: 'Number of Deposits' },
    { x: 314, y: 319, text: 'Withdrawals' },
    { x: 390, y: 319, text: 'Deposits' },
    { x: 460, y: 319, text: 'Closing Balance' },
    { x: 166, y: 309, text: 'Withdrawals' },
    { x: 77, y: 297, text: `${amount(opening)} CR` },
    { x: 183, y: 297, text: String(rows.filter((r) => r.out).length) },
    { x: 258, y: 297, text: String(rows.filter((r) => !r.out).length) },
    { x: 316, y: 297, text: amount(sum(true)) },
    { x: 386, y: 297, text: amount(sum(false)) },
    { x: 462, y: 297, text: `${amount(closing)} CR` },
    ...tableHeader(276),
    { x: 169, y: 254, text: 'Opening Balance' },
    { right: 530, y: 254, text: `${amount(opening)} CR` },
  ]
  const second: Placed[] = [...top(period), ...tableHeader(746)]
  let balance = opening
  rows.forEach((row, i) => {
    const [page, y] = i < onFirst ? [first, 238 - i * 50] : [second, 714 - (i - onFirst) * 50]
    balance += row.out ? -row.minor : row.minor
    // The date sits a little above the row's amounts and the time a little below; the details run down from the date.
    page.push({ x: 66, y: y + 5, text: row.date }, { x: 74, y: y - 5, text: row.time }, { x: 122, y, text: row.date }, { right: row.out ? 389 : 450, y, text: amount(row.minor) }, { right: 530, y, text: `${amount(balance)} CR` })
    row.details.forEach((text, n) => page.push({ x: 169, y: y + 5 - 10 * n, text }))
  })
  second.push({ x: 60, y: 452 - 50 * (rows.length - onFirst), text: 'CUSTOMER NAME' }, { x: 143, y: 452 - 50 * (rows.length - onFirst), text: 'Mr. Ravi Example' })
  return [first, second]
}

const shortDate = (text: string) => {
  const match = SHORT_DATE.exec(text)
  return match ? dated(match[1]!, match[2]!, match[3]!) : null
}

/** IDFC FIRST Bank's savings account statement. Its password is the date of birth, DDMMYYYY. */
export const idfcSavings: StatementRule = {
  id: 'idfc.savings-statement',
  kind: 'finance.statement.idfc.savings',
  recognise: [/^SAVINGS ACCOUNT DETAILS FOR A\/C : \d+$/m, /IDFC FIRST/i],
  read(pages): Statement | string {
    const lines = pages.flatMap((page) => linesOf(page))
    const identifier = lastFour(/^SAVINGS ACCOUNT DETAILS FOR A\/C : (\d+)$/m.exec(lines.map((line) => line.text).join('\n'))?.[1] ?? '')
    const period = /STATEMENT PERIOD : (\d{2})-([A-Z]{3})-(\d{4}) to (\d{2})-([A-Z]{3})-(\d{4})/.exec(lines.find((line) => line.text.startsWith('STATEMENT PERIOD'))?.text ?? '')
    const [from, to] = period ? [dated(period[1]!, period[2]!, period[3]!), dated(period[4]!, period[5]!, period[6]!)] : [null, null]
    const summary = valuesUnder(lines, ['Opening Balance', 'Closing Balance'])
    if (!identifier || !from || !to || !summary) return 'Its account, period or summary could not be read.'
    const rows = []
    const table = rowsOf(pages, { header: HEADER, money: ['Withdrawals', 'Deposits', 'Balance'], date: SHORT_DATE, align: 'top', lead: 6, end: /^CUSTOMER NAME/, skip: /^Opening Balance/ })
    for (const row of table.rows) {
      const paid = row.amounts.filter((a) => a.column !== 'Balance')
      // The transaction's own date, in the first column; the value date beside it may be later.
      const date = shortDate(row.lines.flatMap((line) => line.words).find((word) => word.x < 110 && SHORT_DATE.test(word.text))?.text ?? '')
      if (paid.length !== 1 || !date) return `Page ${row.page}: a row has no date, or not exactly one amount.`
      const details = textIn(row, 165, 284)
      rows.push({ date, direction: paid[0]!.column === 'Withdrawals' ? ('debit' as const) : ('credit' as const), amountMinor: paid[0]!.minor, description: details || null, reference: twelveDigits(details) })
    }
    // Checks beyond the closing balance: no dated line left unread, and the summary's printed withdrawals and deposits (review finding 10).
    if (table.unread) return `Page ${table.unread}: a dated line was not read as a row.`
    const differs = (title: string, what: string, printed: number, read: number) => (printed === read ? undefined : `Page ${pageWith(pages, title)}: the printed ${what} does not match the rows read.`)
    const moved = valuesUnder(lines, ['Withdrawals', 'Deposits'])
    if (!moved) return `Page ${pageWith(pages, 'Closing Balance')}: its summary's totals could not be read.`
    const failed = differs('Closing Balance', 'withdrawals total', moved[0]!, totalOf(rows, 'debit')) ?? differs('Closing Balance', 'deposits total', moved[1]!, totalOf(rows, 'credit'))
    if (failed) return failed
    return { institution: 'IDFC FIRST Bank', identifier: { type: 'account', value: identifier }, accountKind: 'savings', currency: 'INR', from, to, openingMinor: summary[0]!, closingMinor: summary[1]!, rows }
  },
  fixtures: [
    {
      name: 'over two pages, with UPI, IMPS and interest rows',
      pages: made(
        '10012345678',
        '01-NOV-2026 to 30-NOV-2026',
        1_234_567_89,
        [
          { date: '02 Nov 26', time: '09:15', details: ['UPI/DR/633100000501/MADEUP', 'ST/MADE/madeup.store/UPI'], minor: 1_999_00, out: true },
          { date: '04 Nov 26', time: '18:40', details: ['IMPS/P2A/633200000602/ASHA', 'EXAMPLE/MADE/Dinner'], minor: 5_000_00, out: false },
          { date: '18 Nov 26', time: '11:02', details: ['UPI/DR/633300000703/RAVI', 'EXAMPLE/MADE/ravi.example/UPI', 'Account'], minor: 75_50, out: true },
          { date: '30 Nov 26', time: '23:59', details: ['MONTHLY INTEREST', 'CREDIT'], minor: 10_288_06, out: false },
        ],
        2,
      ),
      read: {
        institution: 'IDFC FIRST Bank',
        identifier: { type: 'account', value: '5678' },
        accountKind: 'savings',
        currency: 'INR',
        from: '2026-11-01',
        to: '2026-11-30',
        openingMinor: 123_456_789,
        closingMinor: 124_778_145,
        rows: [
          { date: '2026-11-02', direction: 'debit', amountMinor: 199_900, description: 'UPI/DR/633100000501/MADEUP ST/MADE/madeup.store/UPI', reference: '633100000501' },
          { date: '2026-11-04', direction: 'credit', amountMinor: 500_000, description: 'IMPS/P2A/633200000602/ASHA EXAMPLE/MADE/Dinner', reference: '633200000602' },
          { date: '2026-11-18', direction: 'debit', amountMinor: 7_550, description: 'UPI/DR/633300000703/RAVI EXAMPLE/MADE/ravi.example/UPI Account', reference: '633300000703' },
          { date: '2026-11-30', direction: 'credit', amountMinor: 1_028_806, description: 'MONTHLY INTEREST CREDIT', reference: null },
        ],
      },
    },
  ],
}
