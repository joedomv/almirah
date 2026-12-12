import type { Placed } from '../../../core/core.ts'
import { dated } from '../parsers/alert.ts'
import { lastFour, linesOf, pageWith, rowsOf, textIn, totalOf, valuesUnder, wordIn } from './layout.ts'
import type { Statement, StatementRule } from './statement.ts'

// ICICI Bank's credit card statement: the layout and wording seen 2026-12-11. Its font draws the rupee sign as `, and a
// credit's amount ends in CR. Every name, number, amount, date and merchant in the fixture is made up.

// Page one prints Reward over Points, later pages Reward Points as one; Intl. has its # set a little above.
const HEADER = ['Date', 'SerNo.', 'Transaction Details', 'Intl.', 'Amount (in']
const CARD = /^\d{4}X{8}\d{4}$/

type Made = { date: string; serial: string; details: string; points: string; minor: number; credit?: boolean }

const amount = (minor: number) => `${Math.floor(minor / 100).toLocaleString('en-IN')}.${String(minor % 100).padStart(2, '0')}`

const header = (y: number, left: number): Placed[] => [
  { x: left, y, text: 'Date', size: 6 },
  { x: left + 54, y, text: 'SerNo.', size: 6 },
  { x: left + 97, y, text: 'Transaction Details', size: 6 },
  { x: left + 235, y, text: 'Reward', size: 6 },
  { x: left + 278, y, text: 'Intl.', size: 6 },
  { x: left + 289, y: y + 2, text: '#', size: 6 },
  { x: left + 314, y, text: 'Amount (in', size: 6 },
  { x: left + 352, y, text: '`', size: 6 },
  { x: left + 356, y, text: ')', size: 6 },
  { x: left + 237, y: y - 8, text: 'Points', size: 6 },
  { x: left + 273, y: y - 8, text: 'amount', size: 6 },
]

const row = (made: Made, y: number, left: number): Placed[] => [
  { x: left, y, text: made.date, size: 6 },
  { x: left + 44, y, text: made.serial, size: 6 },
  { x: left + 97, y, text: made.details, size: 6 },
  { x: left + 242, y, text: made.points, size: 6 },
  { right: left + 349, y, text: made.credit ? `${amount(made.minor)} CR` : amount(made.minor) },
]

/** A made-up statement: the summary and the first rows on page one, the rest on page two. */
function made(card: string, period: string, previous: number, rows: Made[], onFirst: number): Placed[][] {
  const credits = rows.filter((r) => r.credit).reduce((sum, r) => sum + r.minor, 0)
  const purchases = rows.filter((r) => !r.credit).reduce((sum, r) => sum + r.minor, 0)
  const first: Placed[] = [
    { x: 38, y: 786, text: 'CREDIT CARD STATEMENT' },
    { x: 38, y: 747, text: 'Mr RAVI EXAMPLE' },
    { x: 79, y: 648, text: 'STATEMENT DATE' },
    { x: 69, y: 637, text: period.split(' to ')[1]! },
    { x: 205, y: 587, text: 'STATEMENT SUMMARY' },
    { x: 81, y: 568, text: 'Total Amount due' },
    { x: 221, y: 567, text: 'Previous Balance' },
    { x: 306, y: 567, text: 'Purchases / Charges' },
    { x: 404, y: 567, text: 'Cash Advances' },
    { x: 488, y: 567, text: 'Payments / Credits' },
    { x: 87, y: 553, text: '`' },
    { x: 93, y: 553, text: amount(previous + purchases - credits) },
    { x: 229, y: 549, text: '`' },
    { x: 235, y: 549, text: amount(previous) },
    { x: 318, y: 549, text: '`' },
    { x: 324, y: 549, text: amount(purchases) },
    { x: 418, y: 549, text: '`' },
    { x: 424, y: 549, text: '0.00' },
    { x: 496, y: 550, text: `\`${amount(credits)}` },
    ...header(466, 208),
    { x: 208, y: 444, text: card },
    ...rows.slice(0, onFirst).flatMap((made, i) => row(made, 430 - 13 * i, 208)),
    { x: 40, y: 53, text: `Statement period : ${period}` },
    { x: 205, y: 15, text: 'ICICI Bank Credit Card Statement' },
  ]
  const second: Placed[] = [...header(776, 35), ...rows.slice(onFirst).flatMap((made, i) => row(made, 763 - 13 * i, 35)), { x: 36, y: 637, text: 'International Spends' }]
  return [first, second]
}

const longDate = (text: string) => {
  const match = /([A-Z][a-z]+) (\d{1,2}), (\d{4})/.exec(text)
  return match ? dated(match[2]!.padStart(2, '0'), match[1]!.slice(0, 3), match[3]!) : null
}

/** ICICI Bank's credit card statement. Its password is the first four letters of the name, lower case, then the birthday's DDMM. */
export const iciciCard: StatementRule = {
  id: 'icici.card-statement',
  kind: 'finance.statement.icici.card',
  recognise: [/^CREDIT CARD STATEMENT$/m, /^Date SerNo\. Transaction Details Reward( Points)? Intl\. (amount )?Amount \(in/m, /ICICI Bank/],
  read(pages): Statement | string {
    const lines = pages.flatMap((page) => linesOf(page))
    // shortcut: one card per statement, the only kind seen; one listing an add-on card is refused, to be read when one is supplied.
    const cards = new Set(lines.flatMap((line) => line.words.filter((word) => CARD.test(word.text)).map((word) => word.text)))
    if (cards.size !== 1) return 'It names no card, or more than one.'
    const identifier = lastFour([...cards][0]!)
    const period = / : (.+) to (.+)$/.exec(lines.find((line) => line.text.startsWith('Statement period :'))?.text ?? '')
    const [from, to] = [longDate(period?.[1] ?? ''), longDate(period?.[2] ?? '')]
    const summary = valuesUnder(lines, ['Previous Balance', 'Total Amount due'])
    if (!identifier || !from || !to || !summary) return 'Its card, period or summary could not be read.'
    const rows = []
    const table = rowsOf(pages, { header: HEADER, money: ['Intl.', 'Amount (in'], date: /^\d{2}\/\d{2}\/\d{4}$/, align: 'middle', reach: 8 })
    for (const row of table.rows) {
      const paid = row.amounts.filter((a) => a.column === 'Amount (in')
      const date = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(row.date.text)
      const day = date && dated(date[1]!, date[2]!, date[3]!)
      if (paid.length !== 1 || !day) return `Page ${row.page}: a row has no date, or not exactly one amount.`
      const details = textIn(row, wordIn(row.header, 'Transaction Details')!.x, row.header.words.find((word) => word.text.startsWith('Reward'))!.x)
      rows.push({ date: day, direction: paid[0]!.mark === 'CR' ? ('credit' as const) : ('debit' as const), amountMinor: paid[0]!.minor, description: details || null, reference: null })
    }
    // Checks beyond the closing balance: no dated line left unread, and the summary's printed purchases, cash and payments (review finding 10).
    if (table.unread) return `Page ${table.unread}: a dated line was not read as a row.`
    const differs = (title: string, what: string, printed: number, read: number) => (printed === read ? undefined : `Page ${pageWith(pages, title)}: the printed ${what} does not match the rows read.`)
    const moved = valuesUnder(lines, ['Purchases / Charges', 'Cash Advances', 'Payments / Credits'])
    if (!moved) return `Page ${pageWith(pages, 'Previous Balance')}: its summary's totals could not be read.`
    const failed = differs('Previous Balance', 'purchases total', moved[0]! + moved[1]!, totalOf(rows, 'debit')) ?? differs('Previous Balance', 'payments total', moved[2]!, totalOf(rows, 'credit'))
    if (failed) return failed
    return { institution: 'ICICI Bank', identifier: { type: 'card', value: identifier }, accountKind: 'credit_card', currency: 'INR', from, to, openingMinor: summary[0]!, closingMinor: summary[1]!, rows, dueMinor: summary[1]! }
  },
  fixtures: [
    {
      name: 'over two pages, with a payment and a refund',
      pages: made(
        '0000XXXXXXXX9876',
        'November 6, 2026 to December 5, 2026',
        7_890_12,
        [
          { date: '07/11/2026', serial: '12000000001', details: 'MADEUP BAZAAR MADEUPNAGAR IN', points: '24', minor: 1_249_00 },
          { date: '12/11/2026', serial: '12000000002', details: 'BBPS Payment received', points: '0', minor: 7_890_12, credit: true },
          { date: '20/11/2026', serial: '12000000003', details: 'MADEUP CINEMAS MADEUPGAON IN', points: '9', minor: 640_50 },
          { date: '01/12/2026', serial: '12000000004', details: 'MADEUP BAZAAR MADEUPNAGAR IN', points: '-12', minor: 499_00, credit: true },
          { date: '03/12/2026', serial: '12000000005', details: 'MADEUP PHARMACY MADEUPPUR IN', points: '7', minor: 356_25 },
        ],
        3,
      ),
      read: {
        institution: 'ICICI Bank',
        identifier: { type: 'card', value: '9876' },
        accountKind: 'credit_card',
        currency: 'INR',
        from: '2026-11-06',
        to: '2026-12-05',
        openingMinor: 789_012,
        closingMinor: 174_675,
        dueMinor: 174_675,
        rows: [
          { date: '2026-11-07', direction: 'debit', amountMinor: 124_900, description: 'MADEUP BAZAAR MADEUPNAGAR IN', reference: null },
          { date: '2026-11-12', direction: 'credit', amountMinor: 789_012, description: 'BBPS Payment received', reference: null },
          { date: '2026-11-20', direction: 'debit', amountMinor: 64_050, description: 'MADEUP CINEMAS MADEUPGAON IN', reference: null },
          { date: '2026-12-01', direction: 'credit', amountMinor: 49_900, description: 'MADEUP BAZAAR MADEUPNAGAR IN', reference: null },
          { date: '2026-12-03', direction: 'debit', amountMinor: 35_625, description: 'MADEUP PHARMACY MADEUPPUR IN', reference: null },
        ],
      },
    },
  ],
}
