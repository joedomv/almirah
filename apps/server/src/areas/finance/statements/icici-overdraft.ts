import type { Placed } from '../../../core/core.ts'
import { dated } from '../parsers/alert.ts'
import { centre, lastFour, linesOf, moneyOf, type Line } from './layout.ts'
import type { Statement, StatementRow, StatementRule } from './statement.ts'

// ICICI Bank's monthly Money Saver statement, an Overdraft loan (TXN-32 to TXN-38): the layout and wording seen 2026-12-11
// on three real statements. One page: the summary as on a day, then dated rows. Every name, number, amount and date in the
// fixtures is made up.
//
// What the real statements settle:
// - The summary's Net Balance (A-B) is the surplus less the principal outstanding, printed with a minus while something is
//   owed. What is owed is the principal outstanding (the limit) less the surplus.
// - "Withdrawal Amount" is money out of the account (what is owed grows), "Deposit Amount" money in. One real month held an
//   internet transfer of the holder's own in the deposit column; only that direction makes the month's interest and interest
//   saved come out right.
// - Interest comes as a pair of rows of one amount, both "<account number>:Transfer Int.Coll:<period>": a withdrawal (the
//   charge, spending) and a deposit (its collection, paid in from the linked savings account, whose own statement shows the
//   debit naming this account). Each statement repeats the last month's pair from the statement before it.
// - Two summary layouts: older statements add a Disbursement Amount column, wrap the sanction amount over two lines and run
//   the surplus and the net balance together as one piece of text.

const DATE = /^(\d{2})-(\d{2})-(\d{4})$/
const dayOf = (text: string | undefined) => {
  const match = DATE.exec(text ?? '')
  return match ? dated(match[1]!, match[2]!, match[3]!) : null
}

/** An amount as this statement prints it, with a leading minus when below zero; never a CR or DR mark. */
const signedMinor = (text: string | undefined) => {
  const negative = text?.startsWith('-') ?? false
  const money = moneyOf((negative ? text?.slice(1) : text) ?? '')
  if (!money || money.mark) return undefined
  return negative ? -money.minor : money.minor
}

/** A yearly rate as printed ("8.5", "8.50"), in basis points. */
const basisPoints = (text: string | undefined) => {
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(text ?? '')
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : undefined
}

// Interest rows name the account and the period they collect, cut short at the column's edge as the bank prints them.
const OCTOBER = '000000007702:Transfer Int.Coll:01-10-2026 to 31-1'
const NOVEMBER = '000000007702:Transfer Int.Coll:01-11-2026 to 30-1'
const DECEMBER = '000000007702:Transfer Int.Coll:01-12-2026 to 31-1'

const UNREAD_ROW = (page: number) => `Page ${page}: a dated line was not read as a row.`

/**
 * The summary's figures: the three before the rate are the principal outstanding, the surplus and the net balance; the three
 * after it the principal and interest for the month and the interest saved. What stands before them differs by layout.
 */
function summaryOf(line: Line) {
  const pieces = line.words.flatMap((word) => word.text.replace(/%$/, ' %').split(/\s+/)).filter(Boolean)
  const at = pieces.indexOf('%')
  if (at < 4 || pieces.length !== at + 4) return undefined
  const [limitMinor, surplusMinor, netMinor] = pieces.slice(at - 4, at - 1).map(signedMinor)
  const [, interestMinor, interestSavedMinor] = pieces.slice(at + 1).map(signedMinor)
  const rateBp = basisPoints(pieces[at - 1])
  if ([limitMinor, surplusMinor, netMinor, interestMinor, interestSavedMinor, rateBp].some((n) => n === undefined)) return undefined
  return { limitMinor: limitMinor!, surplusMinor: surplusMinor!, netMinor: netMinor!, rateBp: rateBp!, interestMinor: interestMinor!, interestSavedMinor: interestSavedMinor! }
}

/** A dated row: value date, transaction date, remarks, and one amount under the withdrawal or the deposit half of the header. */
function rowOf(line: Line, header: { from: number; middle: number; to: number }): StatementRow | undefined {
  const [, posted, ...rest] = line.words
  const amount = rest.pop()
  const minor = signedMinor(amount?.text)
  const date = dayOf(posted?.text)
  const description = rest.map((word) => word.text).join(' ')
  if (!amount || minor === undefined || minor <= 0 || !date || !dayOf(line.words[0]!.text) || !description) return undefined
  const across = centre(amount)
  if (across < header.from || across > header.to) return undefined
  // An internet transfer's reference; interest rows carry the account's own number, which names every one of them.
  const reference = /^INF\/INFT\/(\d+)\//.exec(description)?.[1] ?? null
  return { date, direction: across < header.middle ? 'debit' : 'credit', amountMinor: minor, description, reference }
}

/** ICICI Bank's Money Saver (Overdraft loan) statement. Its password is the 12-digit account number. */
export const iciciOverdraft: StatementRule = {
  id: 'icici.overdraft-statement',
  kind: 'finance.statement.icici.overdraft',
  recognise: [/^Summary of Account \d+ as on \d{2}\/\d{2}\/\d{4}$/m, /^Value date Transaction Date Transaction Remarks Withdrawal Amount Deposit Amount$/m, /No interest benefit will be given on the surplus balance/],
  read(pages): Statement | string {
    const lines = pages.map((page) => linesOf(page))
    const all = lines.flat()
    const title = /^Summary of Account (\d+) as on (\d{2})\/(\d{2})\/(\d{4})$/.exec(all.find((line) => line.text.startsWith('Summary of Account'))?.text ?? '')
    const identifier = lastFour(title?.[1] ?? '')
    const to = title && dated(title[2]!, title[3]!, title[4]!)
    if (!identifier || !to) return 'Its account or the day it is as on could not be read.'
    const valuesPage = lines.findIndex((page) => page.some((line) => line.words.some((word) => /%$/.test(word.text))))
    const values = lines[valuesPage]?.find((line) => line.words.some((word) => /%$/.test(word.text)))
    const summary = values && summaryOf(values)
    if (!summary) return 'Its summary could not be read.'
    if (summary.netMinor !== summary.surplusMinor - summary.limitMinor) return `Page ${valuesPage + 1}: the printed net balance is not the surplus less the principal outstanding.`
    const rows: StatementRow[] = []
    let header: { from: number; middle: number; to: number } | undefined
    for (const [n, page] of lines.entries()) {
      for (const line of page) {
        const columns = line.words.find((word) => word.text.startsWith('Withdrawal'))
        if (columns) {
          // The two amount columns share one heading; each amount sits under its half.
          const end = line.words.at(-1)!.right
          header = { from: columns.x, middle: (columns.x + end) / 2, to: end }
          continue
        }
        if (!DATE.test(line.words[0]!.text)) {
          // An amount in the table on a line that is no row: a row that lost its date, never skipped (review finding 8).
          if (header && line.words.some((word) => signedMinor(word.text) !== undefined)) return `Page ${n + 1}: a line of the table was not read as a row.`
          continue
        }
        const row = header && rowOf(line, header)
        if (!row) return UNREAD_ROW(n + 1)
        rows.push(row)
      }
    }
    const { limitMinor, surplusMinor, rateBp, interestMinor, interestSavedMinor } = summary
    // The month's interest: on the statement's day, one charge and one collection of the printed amount, or none (review finding 8).
    const month = rows.filter((row) => row.date === to && /Int\.Coll/i.test(row.description ?? ''))
    const paired = month.length === 2 && month.some((row) => row.direction === 'debit') && month.some((row) => row.direction === 'credit') && month.every((row) => row.amountMinor === interestMinor)
    if (interestMinor > 0 ? !paired : month.length > 0) return `Page ${valuesPage + 1}: the month's interest is not one charge and one collection of the printed amount.`

    // What is owed: the limit less the surplus. A debt grows with withdrawals, so the opening balance is worked back from it.
    const closingMinor = limitMinor - surplusMinor
    const openingMinor = rows.reduce((sum, row) => sum + (row.direction === 'debit' ? -row.amountMinor : row.amountMinor), closingMinor)
    const from = rows.reduce((first, row) => (row.date < first ? row.date : first), to)
    return { institution: 'ICICI Bank', identifier: { type: 'account', value: identifier }, accountKind: 'overdraft_loan', currency: 'INR', from, to, openingMinor, closingMinor, rows, overdraft: { limitMinor, surplusMinor, rateBp, interestMinor, interestSavedMinor } }
  },
  fixtures: [
    {
      name: 'a month in the older layout, with an internet transfer paid in beside the interest',
      pages: madeUpIciciOverdraft({
        account: '000000007702',
        asOn: '02/12/2026',
        sanctionMinor: 3_123_456_78,
        disbursementMinor: 3_123_456_78,
        limitMinor: 2_534_567_89,
        surplusMinor: 623_456_78,
        rate: '8.50',
        interestMinor: 13_273_97,
        savedMinor: 2_873_42,
        rows: [
          { valueDate: '01-11-2026', date: '02-11-2026', remarks: OCTOBER, minor: 15_321_09, out: true },
          { valueDate: '01-11-2026', date: '02-11-2026', remarks: OCTOBER, minor: 15_321_09, out: false },
          { valueDate: '20-11-2026', date: '20-11-2026', remarks: 'INF/INFT/041100000077/Self', minor: 623_456_78, out: false },
          { valueDate: '01-12-2026', date: '02-12-2026', remarks: NOVEMBER, minor: 13_273_97, out: false },
          { valueDate: '01-12-2026', date: '02-12-2026', remarks: NOVEMBER, minor: 13_273_97, out: true },
        ],
      }),
      read: {
        institution: 'ICICI Bank',
        identifier: { type: 'account', value: '7702' },
        accountKind: 'overdraft_loan',
        currency: 'INR',
        from: '2026-11-02',
        to: '2026-12-02',
        openingMinor: 253_456_789,
        closingMinor: 191_111_111,
        rows: [
          { date: '2026-11-02', direction: 'debit', amountMinor: 1_532_109, description: OCTOBER, reference: null },
          { date: '2026-11-02', direction: 'credit', amountMinor: 1_532_109, description: OCTOBER, reference: null },
          { date: '2026-11-20', direction: 'credit', amountMinor: 62_345_678, description: 'INF/INFT/041100000077/Self', reference: '041100000077' },
          { date: '2026-12-02', direction: 'credit', amountMinor: 1_327_397, description: NOVEMBER, reference: null },
          { date: '2026-12-02', direction: 'debit', amountMinor: 1_327_397, description: NOVEMBER, reference: null },
        ],
        overdraft: { limitMinor: 253_456_789, surplusMinor: 62_345_678, rateBp: 850, interestMinor: 1_327_397, interestSavedMinor: 287_342 },
      },
    },
    {
      name: 'the next month in the newer layout, interest rows only, repeating the last month\'s pair',
      pages: madeUpIciciOverdraft({
        account: '000000007702',
        asOn: '02/01/2027',
        sanctionMinor: 3_123_456_78,
        limitMinor: 2_534_567_89,
        surplusMinor: 623_456_78,
        rate: '8.5',
        interestMinor: 13_456_20,
        savedMinor: 4_331_51,
        rows: [
          { valueDate: '01-12-2026', date: '02-12-2026', remarks: NOVEMBER, minor: 13_273_97, out: false },
          { valueDate: '01-12-2026', date: '02-12-2026', remarks: NOVEMBER, minor: 13_273_97, out: true },
          { valueDate: '01-01-2027', date: '02-01-2027', remarks: DECEMBER, minor: 13_456_20, out: true },
          { valueDate: '01-01-2027', date: '02-01-2027', remarks: DECEMBER, minor: 13_456_20, out: false },
        ],
      }),
      read: {
        institution: 'ICICI Bank',
        identifier: { type: 'account', value: '7702' },
        accountKind: 'overdraft_loan',
        currency: 'INR',
        from: '2026-12-02',
        to: '2027-01-02',
        openingMinor: 191_111_111,
        closingMinor: 191_111_111,
        rows: [
          { date: '2026-12-02', direction: 'credit', amountMinor: 1_327_397, description: NOVEMBER, reference: null },
          { date: '2026-12-02', direction: 'debit', amountMinor: 1_327_397, description: NOVEMBER, reference: null },
          { date: '2027-01-02', direction: 'debit', amountMinor: 1_345_620, description: DECEMBER, reference: null },
          { date: '2027-01-02', direction: 'credit', amountMinor: 1_345_620, description: DECEMBER, reference: null },
        ],
        overdraft: { limitMinor: 253_456_789, surplusMinor: 62_345_678, rateBp: 850, interestMinor: 1_345_620, interestSavedMinor: 433_151 },
      },
    },
  ],
}

/** A made-up row: its two dates (`dd-mm-yyyy`), remarks, and amount, in the withdrawal column when `out`. */
export type MadeUpOverdraftRow = { valueDate: string; date: string; remarks: string; minor: number; out: boolean }

/** A made-up Money Saver statement. `disbursementMinor` gives the older layout, with its Disbursement Amount column. */
export interface MadeUpOverdraft {
  account: string
  /** `dd/mm/yyyy`. */
  asOn: string
  sanctionMinor: number
  disbursementMinor?: number
  limitMinor: number
  surplusMinor: number
  /** As printed, such as `8.50`. */
  rate: string
  interestMinor: number
  savedMinor: number
  rows: MadeUpOverdraftRow[]
}

function amount(minor: number) {
  return `${minor < 0 ? '-' : ''}${Math.floor(Math.abs(minor) / 100)}.${String(Math.abs(minor) % 100).padStart(2, '0')}`
}

/** A made-up statement laid out as ICICI lays out its real one (TXN-26). */
export function madeUpIciciOverdraft(made: MadeUpOverdraft): Placed[][] {
  const net = amount(made.surplusMinor - made.limitMinor)
  const head: Placed[] = [
    { x: 37.5, y: 741.6, text: 'ASHA EXAMPLE' },
    { x: 37.5, y: 727.8, text: 'RAVI EXAMPLE' },
    { x: 37.5, y: 700.2, text: '1,MADE-UP HOUSE,MADE-UP STREET' },
    { x: 37.5, y: 686.4, text: 'City: MADEUPNAGAR State: MADEUPSTATE Pin Code: 100001' },
    { x: 156.7, y: 654.9, text: `Summary of Account ${made.account} as on ${made.asOn}` },
    { x: 396.1, y: 639.2, text: 'Principal' },
    { x: 456.5, y: 633.6, text: 'Interest' },
    { x: 514.5, y: 633.6, text: 'Interest' },
    { x: 397.6, y: 627.9, text: 'Amount' },
    { x: 341.1, y: 622.3, text: 'Rate of' },
    { x: 444.4, y: 622.3, text: 'Paid/Payable' },
    { x: 508.9, y: 622.3, text: 'Saving for' },
    { x: 386.4, y: 616.6, text: 'Paid/Payable' },
    { x: 340.5, y: 611, text: 'Interest' },
    { x: 458.7, y: 611, text: 'for the' },
    { x: 523.7, y: 611, text: 'the' },
    { x: 400.7, y: 605.3, text: 'for the' },
    { x: 452.8, y: 599.7, text: 'month***' },
    { x: 508.7, y: 599.7, text: 'month****' },
    { x: 394.8, y: 594, text: 'month***' },
    { x: 342.3, y: 567.5, text: `${made.rate} %` },
    { x: 405.3, y: 567.5, text: '0.00' },
    { x: 452.5, y: 567.5, text: amount(made.interestMinor) },
    { x: 510.5, y: 567.5, text: amount(made.savedMinor) },
  ]
  const sanction = amount(made.sanctionMinor)
  const columns: Placed[] =
    made.disbursementMinor === undefined
      ? [
          { x: 108.2, y: 627.9, text: 'Current Principal' },
          { x: 186.3, y: 627.9, text: 'Surplus Balance' },
          { x: 52.7, y: 622.3, text: 'Sanction' },
          { x: 263.3, y: 622.3, text: 'Net Balance**' },
          { x: 117.3, y: 616.6, text: 'Outstanding' },
          { x: 191.8, y: 616.6, text: 'Maintained in' },
          { x: 54.4, y: 611, text: 'Amount' },
          { x: 281.8, y: 611, text: '(A-B)' },
          { x: 135.2, y: 605.3, text: '*(A)' },
          { x: 196.4, y: 605.3, text: 'account (B)' },
          { x: 43.2, y: 567.5, text: sanction },
          { x: 118.2, y: 567.5, text: amount(made.limitMinor) },
          { x: 195.1, y: 567.5, text: amount(made.surplusMinor) },
          { x: 265.8, y: 567.5, text: net },
        ]
      : [
          { x: 166.6, y: 633.6, text: 'Current' },
          { x: 224.6, y: 633.6, text: 'Surplus' },
          { x: 291, y: 627.9, text: 'Net' },
          { x: 46.7, y: 622.3, text: 'Sanction' },
          { x: 94, y: 622.3, text: 'Disbursement' },
          { x: 164.1, y: 622.3, text: 'Principal' },
          { x: 223.4, y: 622.3, text: 'Balance' },
          { x: 277.3, y: 616.6, text: 'Balance**' },
          { x: 48.4, y: 611, text: 'Amount' },
          { x: 106.4, y: 611, text: 'Amount' },
          { x: 156.2, y: 611, text: 'Outstanding' },
          { x: 211.8, y: 611, text: 'Maintained in' },
          { x: 287.1, y: 605.3, text: '(A-B)' },
          { x: 174.1, y: 599.7, text: '*(A)' },
          { x: 216.4, y: 599.7, text: 'account (B)' },
          // The sanction amount wraps its last digit onto a line of its own, and the surplus and net run together.
          { x: 39.9, y: 573.1, text: sanction.slice(0, -1) },
          { x: 62.5, y: 561.8, text: sanction.slice(-1) },
          { x: 97.9, y: 567.5, text: amount(made.disbursementMinor) },
          { x: 157.1, y: 567.5, text: amount(made.limitMinor) },
          { x: 215.1, y: 567.5, text: `${amount(made.surplusMinor)} ${net}` },
        ]
  const table: Placed[] = [
    { x: 43.5, y: 517, text: 'Value date' },
    { x: 96.6, y: 517, text: 'Transaction Date' },
    { x: 237.8, y: 517, text: 'Transaction Remarks' },
    // Sized so the heading spans both amount columns, as the bank's wider font does.
    { x: 396.4, y: 517, text: 'Withdrawal Amount Deposit Amount', size: 10 },
  ]
  made.rows.forEach((row, i) => {
    const y = 490 - i * 22.5
    table.push({ x: 40.9, y, text: row.valueDate }, { x: 107.6, y, text: row.date }, { x: 172.5, y, text: row.remarks }, { right: row.out ? 459.9 : 542.4, y, text: amount(row.minor) })
  })
  const notes = [
    '* The current principal outstanding amount does not include any unpaid principal',
    'amount that was due and payable prior to the statement generation date.',
    '** Net balance will be considered for the interest calculation.',
    '*** Any unpaid principal/interest for the previous months are not included in the',
    'amount mentioned above.',
    '****No interest benefit will be given on the surplus balance maintained over and above',
    'the current principal outstanding.',
  ]
  const end = 490 - made.rows.length * 22.5 - 20
  notes.forEach((text, i) => table.push({ x: 74.4, y: end - i * 14, text }))
  return [[...head, ...columns, ...table].map((word) => ({ size: 6, ...word }))]
}
