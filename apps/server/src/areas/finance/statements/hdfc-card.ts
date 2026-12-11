import type { Placed } from '../../../core/core.ts'
import { dated } from '../parsers/alert.ts'
import { lastFour, linesOf, rowsOf, textIn, valuesUnder, wordIn, type Line } from './layout.ts'
import type { Statement, StatementRule } from './statement.ts'

// HDFC Bank's credit card statement: the layout and wording seen 2026-12-11. Its font draws the rupee sign as a C, and a
// credit has a + before it. Every name, number, amount, date and merchant in the fixture is made up.

const HEADER = ['DATE & TIME', 'TRANSACTION DESCRIPTION', 'REWARDS', 'AMOUNT']
const DAY_MONTH_YEAR = /^(\d{2}) ([A-Z][a-z]{2}), (\d{4})$/

type Made = { at: string; description: string[]; minor: number; credit?: boolean; points?: string }

const amount = (minor: number) => `${Math.floor(minor / 100).toLocaleString('en-IN')}.${String(minor % 100).padStart(2, '0')}`

/** The table's header where page `left` puts it: HDFC shifts the columns from page one to the rest. */
const header = (y: number, left: number): Placed[] => [
  { x: left, y, text: 'DATE & TIME', size: 6 },
  { x: left + 81, y, text: 'TRANSACTION DESCRIPTION', size: 6 },
  { x: left + 293, y, text: 'REWARDS', size: 6 },
  { x: left + 360, y, text: 'AMOUNT', size: 6 },
  { x: left + 398, y, text: 'PI', size: 6 },
]

/** One row: its time stamp, its description (around the row's line when it runs to several), points, and the amount. */
const row = (made: Made, y: number, left: number): Placed[] => [
  { x: left, y, text: made.at, size: 6 },
  ...made.description.map((text, n) => ({ x: left + 110, y: y + ((made.description.length - 1) * 9) / 2 - 9 * n, text, size: 6 })),
  ...(made.points ? [{ x: left + 302, y, text: made.points, size: 6 }] : []),
  ...(made.credit ? [{ x: left + 346, y, text: '+', size: 6 }] : []),
  { x: left + 353, y, text: 'C', size: 6 },
  { right: left + 388, y, text: amount(made.minor), size: 6 },
  { x: left + 398, y, text: 'l', size: 6 },
]

/** A made-up statement: the summary and the domestic rows on page one, the international ones on page two. */
function made(card: string, period: string, previous: number, domestic: Made[], international: Made[]): Placed[][] {
  const all = [...domestic, ...international]
  const credits = all.filter((r) => r.credit).reduce((sum, r) => sum + r.minor, 0)
  const debits = all.filter((r) => !r.credit).reduce((sum, r) => sum + r.minor, 0)
  // HDFC prints the total due rounded to the rupee, and carries the exact balance into the next statement.
  const due = Math.round((previous - credits + debits) / 100) * 100
  const first: Placed[] = [
    { x: 27, y: 778, text: 'Regalia Gold Credit Card Statement' },
    { x: 27, y: 743, text: 'RAVI KUMAR' },
    { x: 192, y: 744, text: 'Credit Card No.' },
    { right: 377, y: 744, text: card },
    { x: 192, y: 715, text: 'Statement Date' },
    { right: 377, y: 715, text: period.split(' - ')[1]! },
    { x: 192, y: 700, text: 'Billing Period' },
    { right: 377, y: 700, text: period },
    { x: 156, y: 620, text: 'PAYMENTS/CREDITS' },
    { x: 258, y: 620, text: 'PURCHASES/DEBIT' },
    { x: 40, y: 615, text: 'PREVIOUS STATEMENT DUES' },
    { x: 354, y: 615, text: 'FINANCE CHARGES' },
    { x: 446, y: 615, text: 'TOTAL AMOUNT DUE' },
    { x: 60, y: 592, text: 'C' },
    { x: 73, y: 592, text: amount(previous) },
    { x: 164, y: 592, text: 'C' },
    { x: 177, y: 592, text: amount(credits) },
    { x: 233, y: 592, text: '+' },
    { x: 268, y: 592, text: 'C' },
    { x: 280, y: 592, text: amount(debits) },
    { x: 334, y: 592, text: '+' },
    { x: 372, y: 592, text: 'C' },
    { x: 385, y: 592, text: '0.00' },
    { x: 424, y: 592, text: '=' },
    { x: 446, y: 592, text: 'C' },
    { x: 458, y: 592, text: amount(due) },
    { x: 170, y: 143, text: 'Domestic Transactions' },
    ...header(128, 170),
    { x: 251, y: 113, text: 'RAVI KUMAR' },
    ...domestic.flatMap((made, i) => row(made, 98 - 14 * i, 170)),
  ]
  const second: Placed[] = [
    { x: 30, y: 806, text: 'Regalia Gold Credit Card Statement' },
    { x: 26, y: 515, text: 'International Transactions' },
    ...header(500, 26),
    { x: 136, y: 486, text: 'RAVI KUMAR' },
    ...international.flatMap((made, i) => row(made, 471 - 30 * i, 26)),
    { x: 26, y: 309, text: 'Reward Points Summary' },
    { x: 27, y: 18, text: 'Page 2 of 2' },
  ]
  return [first, second]
}

const longDay = (text: string) => {
  const match = DAY_MONTH_YEAR.exec(text)
  return match ? dated(match[1]!, match[2]!, match[3]!) : null
}

/** The value printed right of a title on the same line. */
const beside = (lines: readonly Line[], title: string) => {
  for (const line of lines) {
    const word = wordIn(line, title)
    if (word) return line.words.find((other) => other.x > word.right)?.text
  }
  return undefined
}

/** HDFC Bank's credit card statement. Its password is not said in the email; the owner supplied it. */
export const hdfcCard: StatementRule = {
  id: 'hdfc.card-statement',
  kind: 'finance.statement.hdfc.card',
  recognise: [/Credit Card Statement/, /^DATE & TIME TRANSACTION DESCRIPTION REWARDS AMOUNT PI$/m, /^PREVIOUS STATEMENT DUES /m],
  read(pages): Statement | string {
    const lines = pages.flatMap((page) => linesOf(page))
    const identifier = lastFour(beside(lines, 'Credit Card No.') ?? '')
    const period = /^(\d{2} [A-Z][a-z]{2}, \d{4}) - (\d{2} [A-Z][a-z]{2}, \d{4})$/.exec(beside(lines, 'Billing Period') ?? '')
    const [from, to] = [longDay(period?.[1] ?? ''), longDay(period?.[2] ?? '')]
    const dues = valuesUnder(lines, ['PREVIOUS STATEMENT DUES', 'FINANCE CHARGES', 'TOTAL AMOUNT DUE'])
    const moved = valuesUnder(lines, ['PAYMENTS/CREDITS', 'PURCHASES/DEBIT'])
    if (!identifier || !from || !to || !dues || !moved) return 'Its card, period or summary could not be read.'
    // The total due is rounded to the rupee; the balance carried forward is the exact sum of the summary's parts (seen 2026-12-11).
    const [previous, charges, total] = dues as [number, number, number]
    const closing = previous - moved[0]! + moved[1]! + charges
    if (Math.abs(closing - total) >= 100) return 'Its summary does not add up to its total due.'
    const rows = []
    // A row is one line, or a few set close around its line; a section's title and header are no row's.
    for (const row of rowsOf(pages, { header: HEADER, money: ['AMOUNT'], date: /^\d{2}\/\d{2}\/\d{4}/, align: 'middle', reach: 7, end: /Points Summary$|^GST Summary$/, skip: /Transactions$|^DATE & TIME / })) {
      const [paid, ...more] = row.amounts
      const date = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(row.anchor.words[0]?.text ?? '')
      const day = date && dated(date[1]!, date[2]!, date[3]!)
      if (!paid || more.length || !day) return 'A row has no date, or not exactly one amount.'
      const from = wordIn(row.header, 'TRANSACTION DESCRIPTION')!.x
      const to = wordIn(row.header, 'REWARDS')!.x
      // A credit is marked by a + just before the amount's rupee sign (read as one word with it when they touch); the
      // points column, further left, has its own + 12.
      const credit = row.anchor.words.some((word) => word.text.startsWith('+') && word.x > to + 30 && word.x < paid.word.x)
      rows.push({ date: day, direction: credit ? ('credit' as const) : ('debit' as const), amountMinor: paid.minor, description: textIn(row, from, to - 40) || null, reference: null })
    }
    return { institution: 'HDFC Bank', identifier: { type: 'card', value: identifier }, accountKind: 'credit_card', currency: 'INR', from, to, openingMinor: previous, closingMinor: closing, rows }
  },
  fixtures: [
    {
      name: 'domestic and international rows, a payment and a refund',
      pages: made('411111XXXXXX4321', '14 Oct, 2026 - 13 Nov, 2026', 18_250_00, [
        { at: '15/10/2026| 20:14', description: ['MADE UP SUPERMARKET BENGALURU'], minor: 2_345_60, points: '+ 46' },
        { at: '20/10/2026| 10:02', description: ['NETBANKING TRANSFER (Ref# ST263000000000000000001)'], minor: 18_250_00, credit: true },
        { at: '02/11/2026| 13:45', description: ['MADEUP FUEL STATION'], minor: 3_000_00, points: '+ 60' },
        { at: '05/11/2026| 19:20', description: ['MADE UP SUPERMARKET BENGALURU'], minor: 120_00, credit: true },
      ], [
        { at: '09/11/2026| 02:30', description: ['MADEUPCLOUD.EXAMPLE SINGAPORE', 'USD 12.00'], minor: 1_034_45, points: '+ 20' },
      ]),
      read: {
        institution: 'HDFC Bank',
        identifier: { type: 'card', value: '4321' },
        accountKind: 'credit_card',
        currency: 'INR',
        from: '2026-10-14',
        to: '2026-11-13',
        openingMinor: 1_825_000,
        closingMinor: 626_005,
        rows: [
          { date: '2026-10-15', direction: 'debit', amountMinor: 234_560, description: 'MADE UP SUPERMARKET BENGALURU', reference: null },
          { date: '2026-10-20', direction: 'credit', amountMinor: 1_825_000, description: 'NETBANKING TRANSFER (Ref# ST263000000000000000001)', reference: null },
          { date: '2026-11-02', direction: 'debit', amountMinor: 300_000, description: 'MADEUP FUEL STATION', reference: null },
          { date: '2026-11-05', direction: 'credit', amountMinor: 12_000, description: 'MADE UP SUPERMARKET BENGALURU', reference: null },
          { date: '2026-11-09', direction: 'debit', amountMinor: 103_445, description: 'MADEUPCLOUD.EXAMPLE SINGAPORE USD 12.00', reference: null },
        ],
      },
    },
  ],
}
