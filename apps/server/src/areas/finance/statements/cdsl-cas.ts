import type { TextItem } from '../../../core/core.ts'
import { assetClassOf, dayOf, isinValid, paise, type Cas, type CasHolding, type CasReader, type CasTransaction, type Reading } from './cas.ts'

/** Pieces of text on one line of a page, left to right. */
interface Line {
  y: number
  items: TextItem[]
  text: string
}

/** Text this close in height is on one line; CDSL's cells on a row share their height exactly. */
const SAME_LINE = 2
/** A wrapped name or ISIN sits at most this far above or below its row's figures. */
const ROW_REACH = 22
/** Left of this, a table's text is names, ISINs and folios; from it on, figures. */
const FIGURES_FROM = 240
/** Why a CAS is not read. Its words never quote the statement. */
class Unread extends Error {}

/** The start of an ISIN, whole or wrapped: a country, then at least eight more letters and digits. */
const ISIN_START = /^[A-Z]{2}[A-Z0-9]{8,10}$/
/** A figure as the tables print it, or `--` for none. */
const FIGURE = /^(-?[\d,]*\d(\.\d+)?|-?\.\d+|--)$/

/** A page's lines, top to bottom. */
function linesOf(page: TextItem[]): Line[] {
  const lines: Line[] = []
  for (const item of [...page].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.at(-1)
    if (line && line.y - item.y <= SAME_LINE) line.items.push(item)
    else lines.push({ y: item.y, items: [item], text: '' })
  }
  for (const line of lines) {
    line.items.sort((a, b) => a.x - b.x)
    line.text = line.items.map((item) => item.text.trim()).join(' ')
  }
  return lines
}

const figuresOf = (line: Line, from = FIGURES_FROM) => line.items.filter((item) => item.x >= from && FIGURE.test(item.text.trim())).map((item) => item.text.trim())

/** Wrapped lines joined back: after a hyphen that ends a word, with no space (`FUND-DIRECT-` `GROWTH`). */
const joined = (parts: string[]) => parts.reduce((all, part) => (!all ? part : /\S-$/.test(all) ? all + part : `${all} ${part}`), '').replace(/\s+/g, ' ').trim()

/**
 * A table's rows: each is a line with `width` figures; the text left of the figures within ROW_REACH of it is its name,
 * ISIN and folio, by the column (`columns`, left edges) each piece starts in. Anything nearer no row, such as a heading, is no part of one.
 */
function rowsOf(lines: Line[], width: number, columns: { isin: [number, number]; name: [number, number]; folio?: [number, number] }, from = FIGURES_FROM) {
  const rows = lines.filter((line) => figuresOf(line, from).length === width).map((line) => ({ y: line.y, figures: figuresOf(line, from), isin: [] as string[], name: [] as string[], folio: [] as string[] }))
  // One pass: lines and rows both run top to bottom, so the row nearest a line only ever moves down (#56 review finding 4).
  let at = 0
  for (const line of lines) {
    while (at + 1 < rows.length && Math.abs(rows[at + 1]!.y - line.y) < Math.abs(rows[at]!.y - line.y)) at++
    const row = rows[at] && Math.abs(rows[at]!.y - line.y) <= ROW_REACH ? rows[at] : undefined
    for (const item of line.items) {
      const within = ([from, to]: [number, number]) => item.x >= from && item.x < to
      // An ISIN that belongs to no row is a row whose figures are not all there: never left out quietly (#56 review finding 5).
      if (!row && within(columns.isin) && ISIN_START.test(item.text.trim())) throw new Unread('A row could not be read whole.')
      if (!row) continue
      if (within(columns.isin)) row.isin.push(item.text.trim())
      else if (within(columns.name)) row.name.push(item.text.trim())
      else if (columns.folio && within(columns.folio)) row.folio.push(item.text.trim())
    }
  }
  return rows
}



const amount = (text: string | undefined) => {
  const minor = text === undefined ? null : paise(text)
  if (minor === null) throw new Unread('A holding\'s units, price or value could not be read.')
  return minor
}

/** Units as printed, checked: a whole or decimal number, more than zero; null for none held, which CDSL may print as `--`. */
const unitsOf = (text: string | undefined) => {
  if (text === '--') return null
  const units = text?.replaceAll(',', '')
  if (units === undefined || !/^\d+(\.\d+)?$/.test(units)) throw new Unread('A holding\'s units, price or value could not be read.')
  return Number(units) === 0 ? null : units
}

/** A row is read whole or not at all: its ISIN checks out, and its value is its units at its price, give or take rounding. */
function holdingOf(isinParts: string[], nameParts: string[], units: string, price: string | undefined, valueMinor: number): CasHolding {
  const isin = isinParts.join('')
  if (!isinValid(isin)) throw new Unread('A holding\'s ISIN does not check out.')
  const priced = Number(price?.replaceAll(',', ''))
  const worth = Number(units) * priced * 100
  if (!Number.isFinite(worth) || !/^[\d,]+(\.\d+)?$/.test(price ?? '')) throw new Unread('A holding\'s units, price or value could not be read.')
  if (Math.abs(worth - valueMinor) > Math.max(100, valueMinor / 1000)) throw new Unread('A holding\'s value is not its units at its price.')
  return { isin, name: nameOf(isin, joined(nameParts)), assetClass: assetClassOf(isin), units, valueMinor }
}

/** A row that holds no units is still checked: its ISIN, and that it is worth nothing (#56 review finding 5). */
function nothing(isinParts: string[], value: string | undefined) {
  if (!isinValid(isinParts.join(''))) throw new Unread('A holding\'s ISIN does not check out.')
  if (value !== '--' && amount(value) !== 0) throw new Unread('A row that holds nothing has a value.')
}

/** A sum of amounts, refused once it is too large to hold exactly (#56 review finding 6). */
function sumOf(values: number[]) {
  const total = values.reduce((sum, value) => sum + value, 0)
  if (!Number.isSafeInteger(total)) throw new Unread('A total is too large to read exactly.')
  return total
}

/**
 * The name to show. CDSL prints a demat security as `ISSUER#DESCRIPTION`: a company's share is named by its issuer, a fund
 * by its scheme, anything else by both. A folio's scheme starts with its scheme code, which goes.
 */
function nameOf(isin: string, printed: string) {
  const [issuer = '', ...rest] = printed.split('#').map((part) => part.trim())
  if (!rest.length) return printed.replace(/^\S+ - /, '')
  if (isin.startsWith('INF')) return rest.join(' ')
  return isin.startsWith('INE') ? issuer : [issuer, ...rest].join(' ')
}

/** Units as an integer at 8 places, signed, for exact sums; `(1.5)` and `-1.5` are both below zero. */
const SCALE = 8
function exactUnits(text: string | undefined): bigint {
  const match = /^(-|\()?([\d,]*\d)(?:\.(\d{1,8}))?\)?$/.exec(text?.trim() ?? '')
  if (!match || (match[1] === '(') !== (text?.trim().endsWith(')') ?? false)) throw new Unread('A transaction\'s units could not be read.')
  const n = BigInt(match[2]!.replaceAll(',', '') + (match[3] ?? '').padEnd(SCALE, '0'))
  return match[1] ? -n : n
}
/** An integer at 8 places, written back with the places the CAS printed. */
const writtenUnits = (n: bigint, places: number) => {
  const text = (n < 0n ? -n : n).toString().padStart(SCALE + 1, '0')
  const whole = text.slice(0, -SCALE)
  return places ? `${whole}.${text.slice(-SCALE, -SCALE + places)}` : whole
}
const placesOf = (text: string) => /\.(\d+)/.exec(text)?.[1]?.length ?? 0

/** A fund transaction's amount as printed (`5000`, `4999.8`, `4,999.75`), in paise. */
function rupees(text: string | undefined): number {
  const match = /^([\d,]*\d)(?:\.(\d{1,2}))?$/.exec(text?.trim() ?? '')
  const minor = match ? BigInt(match[1]!.replaceAll(',', '') + (match[2] ?? '').padEnd(2, '0')) : null
  if (minor === null || minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new Unread('A fund transaction\'s amount could not be read.')
  return Number(minor)
}

/** The figure whose left edge is in `[from, to)`, on a line; undefined when that cell is empty. */
const cell = (line: Line, [from, to]: [number, number]) => line.items.find((item) => item.x >= from && item.x < to && FIGURE_OR_BRACKETED.test(item.text.trim()))?.text.trim()
const FIGURE_OR_BRACKETED = /^(-?[\d,]*\d(\.\d+)?|\([\d,]*\d(\.\d+)?\)|--)$/
const DAY = /^\d{2}-\d{2}-\d{4}$/

/** Lines of words (a description) given to the dated row nearest each, within ROW_REACH, on one page. */
function describe<T extends { y: number; words: string[] }>(rows: T[], lines: { y: number; text: string }[]) {
  for (const line of lines) {
    const row = rows.reduce<T | undefined>((best, one) => (Math.abs(one.y - line.y) <= ROW_REACH && (!best || Math.abs(one.y - line.y) < Math.abs(best.y - line.y)) ? one : best), undefined)
    row?.words.push(line.text)
  }
}

/**
 * Demat transactions (HLD-6), CDSL's columns by left edge: ISIN, Security, Transaction Particulars, Date, Op. Bal, Credit,
 * Debit, Cl. Bal, Stamp Duty. A row with no ISIN goes on from the security above it, and prints no opening balance.
 */
const DEMAT_TXN = { particulars: [215, 300] as [number, number], date: [300, 360] as [number, number], opening: [360, 405] as [number, number], credit: [405, 455] as [number, number], debit: [455, 495] as [number, number], closing: [495, 560] as [number, number] }
/** Fund transactions (HLD-6): Date, Transaction Description, Amount, NAV, Price, Units, Stamp Duty, and two columns never seen used. */
const FUND_TXN = { date: [0, 75] as [number, number], description: [75, 195] as [number, number], amount: [195, 260] as [number, number], price: [320, 380] as [number, number], units: [380, 440] as [number, number], stamp: [440, 500] as [number, number] }

const ROW_UNREAD = 'A transaction row could not be read whole.'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const periodDay = (day: string, month: string, year: string) => dayOf(`${day}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}-${year}`)

/** Every line of a CAS in reading order, read as CDSL lays it out (HLD-5). */
function read(pages: TextItem[][]): Cas {
  let period: { from: string; to: string } | undefined
  let casId: string | null = null
  let holder: string | null = null
  let holderNext = false
  let grandTotal: number | undefined
  const demat: Cas['demat'] = []
  const pending: { dp: string; boId: string; asOf?: string; valueMinor?: number; holdings: CasHolding[] }[] = []
  let folios: { asOf: string; valueMinor?: number; investedMinor?: number; holdings: CasHolding[] } | undefined
  let mode: 'none' | 'demat' | 'folios' | 'demat-txn' | 'fund-txn' = 'none'
  let table: Line[] = []
  let inFunds = false
  // Each demat account's running balance per ISIN, and the ISIN a row without one goes on from; across pages.
  const dematTxns = new Map<string, { balances: Map<string, bigint>; last?: string; transactions: CasTransaction[] }>()
  // The fund whose transactions are being read, and every fund read, to be squared with the folios at the end.
  let fund: { isin: string; balance?: bigint; transactions: CasTransaction[] } | undefined
  const funds: { isin: string; closing: bigint; transactions: CasTransaction[] }[] = []

  /** A transaction's day, which must be in the statement's period (review finding 4). */
  const inPeriod = (day: string | null) => {
    if (day && (!period || day < period.from || day > period.to)) throw new Unread('A transaction is dated outside the statement\'s period.')
    return day
  }

  const dematRows = () => {
    const account = pending.at(-1)
    if (!account) throw new Unread('A demat account\'s transactions name no account.')
    const state = dematTxns.get(account.boId) ?? { balances: new Map<string, bigint>(), transactions: [] }
    dematTxns.set(account.boId, state)
    const rows: { y: number; words: string[]; transaction: CasTransaction }[] = []
    const words: { y: number; text: string }[] = []
    for (const line of table) {
      const date = line.items.find((item) => item.x >= DEMAT_TXN.date[0] && item.x < DEMAT_TXN.date[1] && DAY.test(item.text.trim()))
      const particulars = line.items.filter((item) => item.x >= DEMAT_TXN.particulars[0] && item.x < DEMAT_TXN.particulars[1]).map((item) => item.text.trim()).join(' ')
      if (particulars) words.push({ y: line.y, text: particulars })
      // A line with movement figures and no day it can read is a row read wrongly, never one left out (review finding 4).
      if (!date && line.items.some((item) => item.x >= DEMAT_TXN.opening[0] && FIGURE_OR_BRACKETED.test(item.text.trim()))) throw new Unread(ROW_UNREAD)
      if (!date) continue
      const day = inPeriod(dayOf(date.text.trim()))
      const isin = line.items.find((item) => item.x < 95 && ISIN_START.test(item.text.trim()))?.text.trim() ?? state.last
      if (!day || !isin || !isinValid(isin)) throw new Unread('A demat transaction could not be read whole.')
      const opening = cell(line, DEMAT_TXN.opening)
      const [credit, debit, closing] = [cell(line, DEMAT_TXN.credit), cell(line, DEMAT_TXN.debit), cell(line, DEMAT_TXN.closing)]
      if (credit === undefined || debit === undefined || closing === undefined) throw new Unread('A demat transaction could not be read whole.')
      const before = state.balances.get(isin)
      if (opening !== undefined && before !== undefined && exactUnits(opening) !== before) throw new Unread('A demat account\'s transactions do not agree with its balances.')
      const start = opening !== undefined ? exactUnits(opening) : before
      if (start === undefined) throw new Unread('A demat transaction could not be read whole.')
      const [into, out] = [credit === '--' ? 0n : exactUnits(credit), debit === '--' ? 0n : exactUnits(debit)]
      if ((into > 0n) === (out > 0n) || into < 0n || out < 0n) throw new Unread('A demat transaction could not be read whole.')
      if (start + into - out !== exactUnits(closing)) throw new Unread('A demat account\'s transactions do not agree with its balances.')
      state.balances.set(isin, start + into - out)
      state.last = isin
      const moved = into > 0n ? credit : debit
      const transaction: CasTransaction = { isin, day, kind: into > 0n ? 'in' : 'out', units: moved.replace(/^-/, ''), amountMinor: null, description: '' }
      rows.push({ y: line.y, words: [], transaction })
      state.transactions.push(transaction)
    }
    describe(rows, words)
    for (const row of rows) row.transaction.description = row.words.join(' ')
  }

  const fundRows = () => {
    const rows: { y: number; words: string[]; transaction: CasTransaction }[] = []
    const words: { y: number; text: string }[] = []
    for (const line of table) {
      const isinAt = line.items.findIndex((item) => item.text.trim() === 'ISIN :')
      if (isinAt >= 0) {
        if (fund) throw new Unread('A fund\'s transactions have no closing balance.')
        const isin = line.items[isinAt + 1]?.text.trim() ?? ''
        if (!isinValid(isin)) throw new Unread('A fund transaction\'s ISIN does not check out.')
        fund = { isin, transactions: [] }
        continue
      }
      const balance = /^(Opening|Closing) Balance$/.exec(line.items.filter((item) => item.x < FUND_TXN.amount[0]).map((item) => item.text.trim()).join(' '))
      if (balance) {
        const units = exactUnits(cell(line, [380, 460]))
        if (!fund) throw new Unread('A fund\'s transactions name no fund.')
        if (balance[1] === 'Opening') {
          fund.balance = units
          continue
        }
        if (fund.balance !== units) throw new Unread('A fund\'s transactions do not agree with its balances.')
        funds.push({ isin: fund.isin, closing: units, transactions: fund.transactions })
        fund = undefined
        continue
      }
      const date = line.items.find((item) => item.x < FUND_TXN.date[1] && DAY.test(item.text.trim()))
      const description = line.items.filter((item) => item.x >= FUND_TXN.description[0] && item.x < FUND_TXN.description[1]).map((item) => item.text.trim()).join(' ')
      if (description) words.push({ y: line.y, text: description })
      if (!date && line.items.some((item) => item.x >= FUND_TXN.amount[0] && item.x < FUND_TXN.stamp[1] && FIGURE_OR_BRACKETED.test(item.text.trim()))) throw new Unread(ROW_UNREAD)
      if (!date) continue
      const day = inPeriod(dayOf(date.text.trim()))
      if (!day || !fund || fund.balance === undefined) throw new Unread('A fund transaction could not be read whole.')
      const unitsText = cell(line, FUND_TXN.units)
      const units = exactUnits(unitsText)
      const amountMinor = rupees(cell(line, FUND_TXN.amount))
      const stamp = cell(line, FUND_TXN.stamp)
      const price = Number(cell(line, FUND_TXN.price)?.replaceAll(',', ''))
      const stampMinor = stamp === undefined || stamp === '--' ? 0 : rupees(stamp)
      // Bought: units at their price, plus stamp duty, is what was paid; sold: units at their price is what was got back.
      const worth = (Number(units < 0n ? -units : units) / 10 ** SCALE) * price * 100 + (units > 0n ? stampMinor : 0)
      if (!Number.isFinite(worth) || units === 0n) throw new Unread('A fund transaction could not be read whole.')
      if (Math.abs(worth - amountMinor) > Math.max(100, amountMinor / 1000)) throw new Unread('A fund transaction\'s amount is not its units at their price.')
      fund.balance += units
      const transaction: CasTransaction = { isin: fund.isin, day, kind: units > 0n ? 'buy' : 'sell', units: writtenUnits(units < 0n ? -units : units, placesOf(unitsText!)), amountMinor, description: '' }
      rows.push({ y: line.y, words: [], transaction })
      fund.transactions.push(transaction)
    }
    describe(rows, words)
    for (const row of rows) row.transaction.description = row.words.join(' ')
  }

  // The rows of a table so far, read when it ends: at its total, at a page's end, or when another part begins.
  const flush = () => {
    if (mode === 'demat-txn') dematRows()
    if (mode === 'fund-txn') fundRows()
    if (mode === 'demat') {
      const account = pending.at(-1)!
      for (const row of rowsOf(table, 7, { isin: [0, 95], name: [95, FIGURES_FROM] })) {
        const [current, , , , , price, value] = row.figures
        const units = unitsOf(current)
        if (units) account.holdings.push(holdingOf(row.isin, row.name, units, price, amount(value)))
        else nothing(row.isin, value)
      }
    }
    if (mode === 'folios') {
      // Some months CDSL adds an ARN code column, and expense ratios and commission after the valuation (seen on a September 2026 CAS).
      const rows = table.some((line) => line.text.includes('Expense Ratio'))
        ? rowsOf(table, 9, { name: [0, 88], isin: [88, 138], folio: [138, 178] }, 220)
        : rowsOf(table, 6, { name: [0, 105], isin: [105, 168], folio: [168, FIGURES_FROM] })
      for (const row of rows) {
        const [balance, nav, invested, valuation] = row.figures
        const units = unitsOf(balance)
        if (!units) {
          nothing(row.isin, valuation)
          continue
        }
        const folio = row.folio.join('')
        if (!folio) throw new Unread('A folio\'s number could not be read.')
        folios!.holdings.push({ ...holdingOf(row.isin, row.name, units, nav, amount(valuation)), folio, investedMinor: invested === '--' ? null : amount(invested) })
      }
    }
    table = []
  }

  for (const page of pages) {
    for (const line of linesOf(page)) {
      const said = (pattern: RegExp) => pattern.exec(line.text)
      let found: RegExpExecArray | null
      // The holder is on the line after these words, before their PAN; the CAS ID, where it is printed, on a line of its own.
      if (holderNext) {
        holder = /^(.+?)\s*\(\s*PAN\s*:/.exec(line.text)?.[1]?.trim() ?? null
        holderNext = false
      }
      if (/In the single name of/.test(line.text)) holderNext = true
      if ((found = said(/CAS ID:\s*([A-Z0-9]{4,20})\b/))) casId = found[1]!
      if ((found = said(/Statement for the period from (\d{2})-([A-Z][a-z]{2})-(\d{4}) to (\d{2})-([A-Z][a-z]{2})-(\d{4})/))) {
        const [from, to] = [periodDay(found[1]!, found[2]!, found[3]!), periodDay(found[4]!, found[5]!, found[6]!)]
        if (from && to) period = { from, to }
      } else if (line.items[0]?.text.trim().startsWith('DP Name') && line.items.some((item) => /^BO ID\s*:$/.test(item.text.trim()))) {
        // A demat account's section opens with its DP and BO ID, each in a cell of its own; the account details page has them run together.
        flush()
        mode = 'none'
        const dp = line.items.find((item) => item.x > 40 && item.x < 400)?.text.trim()
        const boId = line.items.find((item) => /^\d{16}$/.test(item.text.trim()))?.text.trim()
        if (!dp || !boId) throw new Unread('A demat account\'s DP or BO ID could not be read.')
        if (pending.some((account) => account.boId === boId)) throw new Unread('A demat account is printed twice.')
        pending.push({ dp, boId, holdings: [] })
      } else if ((found = said(/HOLDING STATEMENT AS ON (\d{2}-\d{2}-\d{4})/))) {
        flush()
        const account = pending.at(-1)
        if (!account) throw new Unread('A holding statement names no demat account.')
        account.asOf = dayOf(found[1]!) ?? undefined
        mode = 'demat'
      } else if (/\bNil Holding\b/.test(line.text)) {
        flush()
        mode = 'none'
        const account = pending.at(-1)
        if (account) account.valueMinor = 0
      } else if ((found = said(/^Portfolio Value\s*`\s*(\S+) as on (\d{2}-\d{2}-\d{4})/))) {
        flush()
        if (mode === 'demat') pending.at(-1)!.valueMinor = amount(found[1])
        mode = 'none'
      } else if ((found = said(/MUTUAL FUND UNITS HELD AS ON (\d{2}-\d{2}-\d{4})/))) {
        flush()
        const asOf = dayOf(found[1]!)
        if (!asOf || folios) throw new Unread('The folios\' date could not be read.')
        folios = { asOf, holdings: [] }
        mode = 'folios'
      } else if ((found = said(/^Grand Total (\S+)(?: (\S+))?$/))) {
        flush()
        if (mode === 'folios') {
          if (found[2] === undefined) throw new Unread('The folios\' total could not be read.')
          folios!.investedMinor = amount(found[1])
          folios!.valueMinor = amount(found[2])
        } else if (found[2] === undefined) grandTotal = amount(found[1])
        mode = 'none'
      } else if (/MUTUAL FUND UNITS HELD WITH/.test(line.text)) {
        flush()
        inFunds = true
        mode = 'none'
      } else if (/STATEMENT OF TRANSACTIONS/.test(line.text)) {
        flush()
        mode = inFunds ? 'fund-txn' : 'demat-txn'
      } else if (mode !== 'none') table.push(line)
    }
    flush()
  }

  if (!period) throw new Unread('The statement\'s period could not be read.')
  for (const account of pending) {
    if (account.valueMinor === undefined) throw new Unread('A demat account has no stated value.')
    if (sumOf(account.holdings.map((holding) => holding.valueMinor)) !== account.valueMinor) throw new Unread('A demat account\'s holdings do not add up to its stated value.')
    const asOf = account.holdings.length ? account.asOf : (account.asOf ?? period.to)
    if (!asOf) throw new Unread('A demat account\'s date could not be read.')
    // HLD-6: each security's balance after the period's transactions is what the account holds at its end.
    const state = dematTxns.get(account.boId)
    for (const [isin, balance] of state?.balances ?? []) {
      const held = account.holdings.find((holding) => holding.isin === isin)
      if (balance !== (held ? exactUnits(held.units) : 0n)) throw new Unread('A demat account\'s closing balance is not what it holds.')
    }
    demat.push({ dp: account.dp, boId: account.boId, asOf, valueMinor: account.valueMinor, holdings: account.holdings, transactions: state?.transactions ?? [] })
  }
  if (fund) throw new Unread('A fund\'s transactions have no closing balance.')
  if (funds.length && !folios) folios = { asOf: period.to, valueMinor: 0, investedMinor: 0, holdings: [] }
  const fundTransactions: CasTransaction[] = []
  for (const one of funds) {
    // A fund's transactions belong to the one folio that holds it; one held in two folios cannot be told apart, and is not guessed.
    const held = folios?.holdings.filter((holding) => holding.isin === one.isin) ?? []
    if (held.length > 1) throw new Unread('A fund\'s transactions cannot be tied to one folio.')
    if (one.closing !== (held[0] ? exactUnits(held[0].units) : 0n)) throw new Unread('A fund\'s closing balance is not what its folio holds.')
    fundTransactions.push(...one.transactions.map((transaction) => (held[0]?.folio ? { ...transaction, folio: held[0].folio } : transaction)))
  }
  if (folios) {
    const { asOf, valueMinor, investedMinor, holdings } = folios
    if (valueMinor === undefined || sumOf(holdings.map((holding) => holding.valueMinor)) !== valueMinor || sumOf(holdings.map((holding) => holding.investedMinor ?? 0)) !== investedMinor) {
      throw new Unread('The folios do not add up to their stated total.')
    }
    folios = { asOf, valueMinor, holdings }
  }
  // Every section is valued on one day, the statement's last (#56 review finding 7).
  if ([...demat.map((account) => account.asOf), ...(folios ? [folios.asOf] : [])].some((day) => day !== period!.to)) throw new Unread('The statement\'s sections are valued on different days.')
  const total = sumOf([...demat.map((account) => account.valueMinor), folios?.valueMinor ?? 0])
  if (grandTotal === undefined || total !== grandTotal) throw new Unread('The accounts do not add up to the statement\'s grand total.')
  return { depository: 'CDSL', casId, holder, ...period, demat, folios: folios ? { asOf: folios.asOf, valueMinor: folios.valueMinor!, holdings: folios.holdings, transactions: fundTransactions } : null }
}

/** CDSL's consolidated account statement (HLD-5), as CDSL lays it out. */
export const cdslCas: CasReader = {
  recognises: (pages) => {
    const opening = pages.slice(0, 2).flatMap((page) => page.map((item) => item.text)).join('\n')
    return opening.includes('Central Depository Services (India) Limited') && opening.includes('CONSOLIDATED ACCOUNT STATEMENT')
  },
  read: (pages): Reading => {
    try {
      return { read: read(pages) }
    } catch (e) {
      if (e instanceof Unread) return { unread: e.message }
      throw e
    }
  },
}
