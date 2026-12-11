import type { TextItem } from '../../../core/core.ts'
import { assetClassOf, dayOf, isinValid, paise, type Cas, type CasHolding, type CasReader, type Reading } from './cas.ts'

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
const FIGURE = /^(-?[\d,]*\d(\.\d+)?|--)$/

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

const figuresOf = (line: Line) => line.items.filter((item) => item.x >= FIGURES_FROM && FIGURE.test(item.text.trim())).map((item) => item.text.trim())

/** Wrapped lines joined back: after a hyphen that ends a word, with no space (`FUND-DIRECT-` `GROWTH`). */
const joined = (parts: string[]) => parts.reduce((all, part) => (!all ? part : /\S-$/.test(all) ? all + part : `${all} ${part}`), '').replace(/\s+/g, ' ').trim()

/**
 * A table's rows: each is a line with `width` figures; the text left of the figures within ROW_REACH of it is its name,
 * ISIN and folio, by the column (`columns`, left edges) each piece starts in. Anything nearer no row, such as a heading, is no part of one.
 */
function rowsOf(lines: Line[], width: number, columns: { isin: [number, number]; name: [number, number]; folio?: [number, number] }) {
  const rows = lines.filter((line) => figuresOf(line).length === width).map((line) => ({ y: line.y, figures: figuresOf(line), isin: [] as string[], name: [] as string[], folio: [] as string[] }))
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
  let mode: 'none' | 'demat' | 'folios' = 'none'
  let table: Line[] = []

  // The rows of a table so far, read when it ends: at its total, at a page's end, or when another part begins.
  const flush = () => {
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
      for (const row of rowsOf(table, 6, { name: [0, 105], isin: [105, 168], folio: [168, FIGURES_FROM] })) {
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
      } else if (/STATEMENT OF TRANSACTIONS|MUTUAL FUND UNITS HELD WITH/.test(line.text)) {
        flush()
        mode = 'none'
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
    demat.push({ dp: account.dp, boId: account.boId, asOf, valueMinor: account.valueMinor, holdings: account.holdings })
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
  return { depository: 'CDSL', casId, holder, ...period, demat, folios: folios ? { asOf: folios.asOf, valueMinor: folios.valueMinor!, holdings: folios.holdings } : null }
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
