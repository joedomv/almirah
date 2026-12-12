import type { Placed } from '../../../core/core.ts'
import { dated } from '../parsers/alert.ts'
import { lastFour, linesOf, moneyOf, pageWith, rowsOf, textIn, totalOf } from './layout.ts'
import type { Statement, StatementRule } from './statement.ts'

// ICICI Bank's savings account statement: the layout and wording seen 2026-12-11. Every name, number, amount, date and
// particular in the fixture is made up.

const HEADER = ['DATE', 'MODE', 'PARTICULARS', 'DEPOSITS', 'WITHDRAWALS', 'BALANCE']

type Made = { date: string; particulars: string[]; minor: number; out: boolean }

const amount = (minor: number) => `${Math.floor(minor / 100).toLocaleString('en-IN')}.${String(minor % 100).padStart(2, '0')}`

/** A made-up statement on one page: the brought-forward balance, the rows, and their totals. */
function made(account: string, period: string, opening: number, rows: Made[]): Placed[][] {
  let balance = opening
  let [paidIn, paidOut] = [0, 0]
  const page: Placed[] = [
    { x: 34, y: 717, text: 'MR.RAVI EXAMPLE' },
    { x: 34, y: 598, text: 'Here is your Statement summary for Customer ID XXXXX1234 as on November 30, 2026.' },
    { x: 34, y: 578, text: 'ACCOUNT DETAILS - INR' },
    { x: 37, y: 492, text: 'Statement of Transactions in Savings' },
    { x: 159, y: 492, text: 'Account' },
    { x: 189, y: 492, text: `${account} in INR for the period ${period}` },
    { x: 37, y: 470, text: 'DATE' },
    { x: 77, y: 470, text: 'MODE' },
    { x: 144, y: 470, text: 'PARTICULARS' },
    { x: 373, y: 470, text: 'DEPOSITS' },
    { x: 431, y: 470, text: 'WITHDRAWALS' },
    { x: 527, y: 470, text: 'BALANCE' },
    { x: 35, y: 456, text: '01-11-2026' },
    { x: 144, y: 456, text: 'B/F' },
    { right: 559, y: 456, text: amount(opening) },
  ]
  rows.forEach((row, i) => {
    const y = 430 - i * 30
    balance += row.out ? -row.minor : row.minor
    if (row.out) paidOut += row.minor
    else paidIn += row.minor
    page.push({ x: 35, y, text: row.date }, { right: row.out ? 486 : 407, y, text: amount(row.minor) }, { right: 559, y, text: amount(balance) })
    // The particulars sit around the row's line, as ICICI centres them.
    const first = y + ((row.particulars.length - 1) * 8) / 2
    row.particulars.forEach((text, n) => page.push({ x: 144, y: first - 8 * n, text }))
  })
  const end = 430 - rows.length * 30
  page.push({ x: 141, y: end, text: 'Total:' }, { right: 407, y: end, text: amount(paidIn) }, { right: 486, y: end, text: amount(paidOut) }, { right: 559, y: end, text: amount(balance) })
  page.push({ x: 33, y: 43, text: 'Registered Office: ICICI Bank Made-up House, Made-up Street, Madeupnagar 100001.' })
  return [page]
}

const MONTH_DAY_YEAR = /^([A-Z][a-z]+) (\d{2}), (\d{4})$/
const longDate = (text: string) => {
  const match = MONTH_DAY_YEAR.exec(text)
  return match ? dated(match[2]!, match[1]!.slice(0, 3), match[3]!) : null
}
const dayOf = (text: string) => {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text)
  return match ? dated(match[1]!, match[2]!, match[3]!) : null
}

/** ICICI Bank's savings account statement. Its password is the first four letters of the name, lower case, then the birthday's DDMM. */
export const iciciSavings: StatementRule = {
  id: 'icici.savings-statement',
  kind: 'finance.statement.icici.savings',
  recognise: [/^Statement of Transactions in Savings Account \S+ in INR for the period /m, /ICICI Bank/],
  read(pages): Statement | string {
    const lines = pages.flatMap((page) => linesOf(page))
    const title = /^Statement of Transactions in Savings Account (\S+) in INR for the period (.+) - (.+)$/.exec(lines.find((line) => line.text.startsWith('Statement of Transactions in Savings Account'))?.text ?? '')
    const identifier = lastFour(title?.[1] ?? '')
    const [from, to] = [longDate(title?.[2] ?? ''), longDate(title?.[3] ?? '')]
    const total = lines.find((line) => line.words[0]?.text === 'Total:')
    const closing = total && moneyOf(total.words.at(-1)!.text)?.minor
    if (!identifier || !from || !to || closing === undefined) return 'Its account, period or closing balance could not be read.'
    let opening: number | undefined
    const rows = []
    const table = rowsOf(pages, { header: HEADER, money: ['DEPOSITS', 'WITHDRAWALS', 'BALANCE'], date: /^\d{2}-\d{2}-\d{4}$/, align: 'middle', end: /^Total:/ })
    for (const row of table.rows) {
      const particulars = textIn(row, 140, 365)
      const paid = row.amounts.filter((a) => a.column !== 'BALANCE')
      // The balance brought forward from the period before opens the statement.
      if (particulars === 'B/F' && paid.length === 0 && opening === undefined) {
        opening = row.amounts[0]!.minor
        continue
      }
      const date = dayOf(row.date.text)
      if (paid.length !== 1 || !date) return `Page ${row.page}: a row has no date, or not exactly one amount.`
      rows.push({ date, direction: paid[0]!.column === 'WITHDRAWALS' ? ('debit' as const) : ('credit' as const), amountMinor: paid[0]!.minor, description: particulars || null, reference: /^UPI\/(\d{12})\//.exec(particulars)?.[1] ?? null })
    }
    if (opening === undefined) return 'Its opening balance could not be read.'
    // Checks beyond the closing balance: no dated line left unread, and the Total line's printed deposits and withdrawals (review finding 10).
    if (table.unread) return `Page ${table.unread}: a dated line was not read as a row.`
    const differs = (title: string, what: string, printed: number, read: number) => (printed === read ? undefined : `Page ${pageWith(pages, title)}: the printed ${what} does not match the rows read.`)
    const printed = total!.words.map((word) => moneyOf(word.text)?.minor).filter((minor) => minor !== undefined)
    if (printed.length !== 3) return `Page ${pageWith(pages, 'Total:')}: its totals could not be read.`
    const failed = differs('Total:', 'deposits total', printed[0]!, totalOf(rows, 'credit')) ?? differs('Total:', 'withdrawals total', printed[1]!, totalOf(rows, 'debit'))
    if (failed) return failed
    return { institution: 'ICICI Bank', identifier: { type: 'account', value: identifier }, accountKind: 'savings', currency: 'INR', from, to, openingMinor: opening, closingMinor: closing, rows }
  },
  fixtures: [
    {
      name: 'a month of UPI, card and interest rows',
      pages: made('XXXXXXXX6789', 'November 01, 2026 - November 30, 2026', 54_321_00, [
        { date: '03-11-2026', particulars: ['UPI/632100000301/Lunch/cafe@madeup/', 'MADE UP CAFE'], minor: 450_00, out: true },
        { date: '07-11-2026', particulars: ['NEFT-MADEUPCO0123-MADE UP EMPLOYER', 'LTD-SALARY'], minor: 60_000_00, out: false },
        { date: '15-11-2026', particulars: ['UPI/632200000402/Rent/asha.example@madeup/', 'ASHA EXAMPLE/MADE0000000', 'Rent for November'], minor: 25_000_00, out: true },
        { date: '30-11-2026', particulars: ['000101000001:Int.Pd:01-08-2026 to', '31-10-2026'], minor: 312_75, out: false },
      ]),
      read: {
        institution: 'ICICI Bank',
        identifier: { type: 'account', value: '6789' },
        accountKind: 'savings',
        currency: 'INR',
        from: '2026-11-01',
        to: '2026-11-30',
        openingMinor: 5_432_100,
        closingMinor: 8_918_375,
        rows: [
          { date: '2026-11-03', direction: 'debit', amountMinor: 45_000, description: 'UPI/632100000301/Lunch/cafe@madeup/ MADE UP CAFE', reference: '632100000301' },
          { date: '2026-11-07', direction: 'credit', amountMinor: 6_000_000, description: 'NEFT-MADEUPCO0123-MADE UP EMPLOYER LTD-SALARY', reference: null },
          { date: '2026-11-15', direction: 'debit', amountMinor: 2_500_000, description: 'UPI/632200000402/Rent/asha.example@madeup/ ASHA EXAMPLE/MADE0000000 Rent for November', reference: '632200000402' },
          { date: '2026-11-30', direction: 'credit', amountMinor: 31_275, description: '000101000001:Int.Pd:01-08-2026 to 31-10-2026', reference: null },
        ],
      },
    },
  ],
}
