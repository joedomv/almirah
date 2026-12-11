import type { TextItem } from '../../../core/core.ts'

/** A run of text on a page: its left and right edges and its baseline, in points from the page's bottom left. */
export interface Word {
  x: number
  right: number
  y: number
  text: string
}

/** The statements job's pieces of text as words with a right edge, trimmed; blank ones dropped (TXN-26). */
export const wordsOf = (pages: readonly TextItem[][]): Word[][] =>
  pages.map((page) => page.flatMap((item) => (item.text.trim() ? [{ x: item.x, right: Math.round((item.x + item.width) * 10) / 10, y: item.y, text: item.text.trim() }] : [])))

// Reading a statement's pages by where each word sits (TXN-26): lines, columns, and a table's rows. Every function here is
// linear or close to it in the words of a page, and none trusts the PDF: anything it cannot place is left out, and a rule
// that then finds less than it needs says the statement cannot be read.

/** Words on one baseline, left to right, and their text joined by single spaces. */
export interface Line {
  y: number
  words: Word[]
  text: string
}

/** Words whose baselines are this close are one line: banks set a row's cells a point or so apart. */
const SAME_LINE = 1.5

/** A page's words as lines, top to bottom. */
export function linesOf(page: readonly Word[]): Line[] {
  const lines: Line[] = []
  for (const word of [...page].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = lines.at(-1)
    if (last && last.y - word.y <= SAME_LINE) last.words.push(word)
    else lines.push({ y: word.y, words: [word], text: '' })
  }
  for (const line of lines) {
    line.words.sort((a, b) => a.x - b.x)
    line.text = line.words.map((word) => word.text).join(' ')
  }
  return lines
}

/** Every page's lines as one text, a line to a row of text: what a rule recognises its format by. */
export const textOf = (pages: readonly Word[][]) =>
  pages
    .map((page) => linesOf(page).map((line) => line.text).join('\n'))
    .join('\n')

/** The middle of a word, across. */
export const centre = (word: Word) => (word.x + word.right) / 2

// An amount as statements print it: grouped the Indian or Western way, two decimals; perhaps after a rupee mark (some
// banks' fonts give it as ` or C) and perhaps followed by CR or DR.
const MONEY = /^(?:[`₹]\s?)?(\d{1,3}(?:,\d{2,3})*|\d+)\.(\d{2})(?:\s?(CR|DR|Cr|Dr))?$/

/** An amount in whole minor units, and the CR or DR it was marked with; undefined for a word that is no amount. */
export function moneyOf(text: string): { minor: number; mark: 'CR' | 'DR' | undefined } | undefined {
  const match = MONEY.exec(text)
  if (!match) return undefined
  const minor = Number(match[1]!.replace(/,/g, '') + match[2]!)
  if (!Number.isSafeInteger(minor)) return undefined
  const mark = match[3] === undefined ? undefined : match[3].toUpperCase() === 'CR' ? ('CR' as const) : ('DR' as const)
  return { minor, mark }
}

/** The line that holds every one of `titles` as a word of its own, if any. */
export const lineWith = (lines: readonly Line[], titles: readonly string[]) =>
  lines.find((line) => titles.every((title) => line.words.some((word) => word.text === title)))

/** The word in `line` that is exactly `title`. */
export const wordIn = (line: Line, title: string) => line.words.find((word) => word.text === title)

/** An amount in minor units, below zero when marked DR. */
const signedMoney = (text: string) => {
  const money = moneyOf(text)
  return money && (money.mark === 'DR' ? -money.minor : money.minor)
}

/** A count, such as a summary's number of debits. */
export const countOf = (text: string) => (/^\d{1,6}$/.test(text) ? Number(text) : undefined)

/**
 * Amounts printed under titles in a summary box: the line with every title, then for each title the amount on the next
 * few lines below it whose middle is nearest the title's. Undefined unless every title has one.
 */
export function valuesUnder(lines: readonly Line[], titles: readonly string[], valueOf: (text: string) => number | undefined = signedMoney): number[] | undefined {
  const at = lines.findIndex((line) => titles.every((title) => line.words.some((word) => word.text === title)))
  if (at < 0) return undefined
  const header = lines[at]!
  const below = lines.slice(at + 1).filter((line) => header.y - line.y <= 30)
  const values: number[] = []
  for (const title of titles) {
    const over = centre(wordIn(header, title)!)
    let best: { distance: number; minor: number } | undefined
    for (const line of below)
      for (const word of line.words) {
        const value = valueOf(word.text)
        const distance = Math.abs(centre(word) - over)
        if (value !== undefined && distance < 40 && (!best || distance < best.distance)) best = { distance, minor: value }
      }
    if (!best) return undefined
    values.push(best.minor)
  }
  return values
}

/** One row of a statement's table: its first line with an amount, and every line that belongs to it, top to bottom. */
export interface Row {
  /** Its page, from 1, for a message to name. */
  page: number
  /** Its page's header line, where the column titles sit on that page. */
  header: Line
  anchor: Line
  /** The word on its first line that the table's `date` matched: other words, such as a side column's, may sit left of it. */
  date: Word
  lines: Line[]
  /** The amounts on its first line, each under the money column whose title is nearest. */
  amounts: { column: string; minor: number; mark: 'CR' | 'DR' | undefined; word: Word }[]
}

export interface Table {
  /** The column titles, each a word of its own on the header line; the header is the first line holding all of them. */
  header: readonly string[]
  /** Which of those titles head columns of amounts. */
  money: readonly string[]
  /** A row starts on a line with an amount and a word this matches (its date). */
  date: RegExp
  /** Where a row's other lines sit: below its first line (`top`), or around it (`middle`, by the nearest first line). */
  align: 'top' | 'middle'
  /** How far above its first line a `top` row begins, for a bank that sets the date a little above the amounts. */
  lead?: number
  /** The table ends at a line this matches, on any page. */
  end?: RegExp
  /** Lines inside the table that belong to no row, such as an opening balance's. */
  skip?: RegExp
  /** How far, in points, a line may sit from its row's first line and still belong to it (60 unless given). */
  reach?: number
}


/**
 * The rows of a statement's table, page after page: each page that repeats the header continues it. `unread` is the first
 * page (from 1) holding a dated line no row took: in the table but in no row, or on a page with no header at all. A rule
 * refuses such a statement, since its rows may balance without the ones it missed (review of #48 finding 10).
 */
export function rowsOf(pages: readonly Word[][], table: Table): { rows: Row[]; unread: number | undefined } {
  const rows: Row[] = []
  let unread: number | undefined
  const dated = (line: Line) => line.words.some((word) => table.date.test(word.text))
  for (const [n, page] of pages.entries()) {
    const lines = linesOf(page)
    const at = lines.findIndex((line) => table.header.every((title) => line.words.some((word) => word.text === title)))
    if (at < 0) {
      if (unread === undefined && lines.some(dated)) unread = n + 1
      continue
    }
    const header = lines[at]!
    const columns = table.money.map((title) => ({ title, at: centre(wordIn(header, title)!) }))
    const body: Line[] = []
    for (const line of lines.slice(at + 1)) {
      if (table.end?.test(line.text)) break
      if (!table.skip?.test(line.text)) body.push(line)
    }
    const amountsOf = (line: Line) =>
      line.words.flatMap((word) => {
        const money = moneyOf(word.text)
        if (!money) return []
        const nearest = columns.reduce((a, b) => (Math.abs(b.at - centre(word)) < Math.abs(a.at - centre(word)) ? b : a))
        return [{ column: nearest.title, ...money, word }]
      })
    const anchors = body.filter((line) => line.words.some((word) => table.date.test(word.text)) && amountsOf(line).length > 0)
    const found = anchors.map((anchor) => ({ page: n + 1, header, anchor, date: anchor.words.find((word) => table.date.test(word.text))!, lines: [] as Line[], amounts: amountsOf(anchor) }))
    // One pass: lines and rows both run top to bottom, so the row a line belongs to only ever moves down (review of #48
    // finding 11). `next` is the first row whose first line is below this line (or, for `top`, starts below it).
    let next = 0
    for (const line of body) {
      if (table.align === 'middle') while (next < found.length && found[next]!.anchor.y >= line.y) next++
      else while (next < found.length && found[next]!.anchor.y + (table.lead ?? 0) >= line.y - SAME_LINE) next++
      const [above, below] = [found[next - 1], found[next]]
      const owner =
        table.align === 'middle'
          ? above && (!below || Math.abs(above.anchor.y - line.y) <= Math.abs(below.anchor.y - line.y)) ? above : below
          : above
      if (owner && Math.abs(owner.anchor.y - line.y) <= (table.reach ?? 60)) owner.lines.push(line)
      else if (unread === undefined && dated(line)) unread = n + 1
    }
    rows.push(...found)
  }
  return { rows, unread }
}

/** The page (from 1) whose words include `title`, for a check to name. */
export const pageWith = (pages: readonly Word[][], title: string) => pages.findIndex((page) => page.some((word) => word.text === title)) + 1

/** The total of a statement's rows in one direction. */
export const totalOf = (rows: readonly { direction: 'debit' | 'credit'; amountMinor: number }[], direction: 'debit' | 'credit') => rows.filter((row) => row.direction === direction).reduce((sum, row) => sum + row.amountMinor, 0)

/** The words of a row that sit in a column band, from `from` to `to` across, in reading order, as one text. */
export const textIn = (row: Row, from: number, to: number) =>
  row.lines
    .flatMap((line) => line.words.filter((word) => word.x >= from - 1 && word.x < to))
    .map((word) => word.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()

/** The UPI, IMPS or NEFT reference a narration carries: a run of exactly twelve digits. */
export const twelveDigits = (text: string) => /(?<!\d)\d{12}(?!\d)/.exec(text)?.[0] ?? null

/** The last four digits of a masked account or card number, such as `XXXXXXXX1234` or `0000XXXXXXXX1234`. */
export const lastFour = (text: string) => /(\d{4})\D*$/.exec(text)?.[1]
