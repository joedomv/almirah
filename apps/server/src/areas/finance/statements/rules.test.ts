import { describe, expect, test } from 'vitest'
import { createPdfWork } from '../../../core/documents/pdf.ts'
import { madeUpPdf } from '../../../core/documents/made-up-pdf.ts'
import type { Placed } from '../../../core/core.ts'
import { statementRules } from './index.ts'
import { rowsOf, textOf, wordsOf, type Word } from './layout.ts'
import { addsUp, ruleFor } from './statement.ts'

const pdfs = createPdfWork()

/** A made-up statement as the server reads it: drawn into a PDF, then read back in the PDF child with its layout. */
async function pagesOf(pages: Placed[][]) {
  const opened = await pdfs.open(await madeUpPdf(pages), [], { text: true })
  if (opened.state !== 'open' || !opened.pages) throw new Error('The made-up statement did not open.')
  return wordsOf(opened.pages)
}

test('every statement rule has a made-up fixture and a finance.statement kind (TXN-26)', () => {
  expect(statementRules.length).toBe(6)
  for (const rule of statementRules) {
    expect(rule.fixtures.length, rule.id).toBeGreaterThan(0)
    expect(rule.kind).toMatch(/^finance\.statement\./)
  }
})

describe.each(statementRules.map((rule) => [rule.id, rule] as const))('%s', (_, rule) => {
  test.each(rule.fixtures.map((fixture) => [fixture.name, fixture] as const))('reads its made-up statement %s, by its own rule alone, and it adds up (TXN-25, TXN-26)', async (_, fixture) => {
    const pages = await pagesOf(fixture.pages)
    const text = textOf(pages)
    expect(statementRules.filter((each) => each.recognise.every((pattern) => pattern.test(text))).map((each) => each.id)).toEqual([rule.id])
    expect(ruleFor(statementRules, pages)).toBe(rule)
    const read = rule.read(pages)
    expect(read).toEqual(fixture.read)
    expect(addsUp(fixture.read)).toBe(true)
  })
})

/** A fixture with one printed word changed, as a misprint or a misread would leave it. */
const altered = (pages: Placed[][], from: string, to: string) => {
  let done = false
  const out = pages.map((page) => page.map((word) => (!done && word.text === from ? ((done = true), { ...word, text: to }) : word)))
  if (!done) throw new Error(`No word ${from} in the fixture.`)
  return out
}
const ruleOf = (id: string) => statementRules.find((rule) => rule.id === id)!

test.each([
  ['hdfc.savings-statement', '1,290.00', '1,290.01', /^Page 2: the printed debit total does not match the rows read\.$/],
  ['icici.savings-statement', '60,312.75', '60,312.76', /^Page 1: the printed deposits total does not match the rows read\.$/],
  ['idfc.savings-statement', '2,074.50', '2,074.51', /^Page 1: the printed withdrawals total does not match the rows read\.$/],
  ['hdfc.card-statement', '6,380.05', '6,380.06', /^Page 1: the printed purchases total does not match the rows read\.$/],
  ['icici.card-statement', '2,245.75', '2,245.76', /^Page 1: the printed purchases total does not match the rows read\.$/],
])('%s: a printed total that the rows do not make refuses the statement, naming the page and the check (review finding 10)', async (id, from, to, reason) => {
  const rule = ruleOf(id)
  expect(rule.read(await pagesOf(altered(rule.fixtures[0]!.pages, from, to)))).toMatch(reason)
})

test('a dated line on a page the rule did not read as a table refuses the statement, naming the page (review finding 10)', async () => {
  const rule = ruleOf('hdfc.savings-statement')
  const pages = rule.fixtures[0]!.pages
  // A third page with no header, holding a row-shaped line: an equal debit and credit there would leave the balances adding up.
  const stray: Placed[] = [{ x: 52, y: 515, text: '29/11/2026' }, { x: 111, y: 515, text: 'MADE-UP LOST ROW' }, { right: 358, y: 515, text: '10.00' }, { right: 443, y: 515, text: '0.00' }, { right: 561, y: 515, text: '1.00' }]
  expect(rule.read(await pagesOf([...pages, stray]))).toBe('Page 3: a dated line was not read as a row.')
})

test('a statement of 20,000 rows is laid out in one pass, well within a second (review finding 11)', () => {
  const page: Word[] = [
    { x: 55, right: 89, y: 100_000, text: 'Txn Date' },
    { x: 296, right: 343, y: 100_000, text: 'Withdrawals' },
    { x: 386, right: 420, y: 100_000, text: 'Deposits' },
  ]
  for (let i = 1; i <= 20_000; i++) {
    const y = 100_000 - i * 4
    page.push({ x: 52, right: 92, y, text: '05/12/2026' }, { x: 333, right: 358, y, text: '1.00' }, { x: 111, right: 200, y: y - 2, text: 'MADE-UP' })
  }
  const started = performance.now()
  for (const align of ['top', 'middle'] as const) expect(rowsOf([page], { header: ['Txn Date', 'Withdrawals', 'Deposits'], money: ['Withdrawals', 'Deposits'], date: /^\d{2}\/\d{2}\/\d{4}$/, align }).rows).toHaveLength(20_000)
  expect(performance.now() - started).toBeLessThan(1_000)
})

test('an Overdraft loan statement whose printed net balance is not the surplus less the principal outstanding is refused (TXN-36)', async () => {
  const rule = ruleOf('icici.overdraft-statement')
  const net = `-${(rule.fixtures[0]!.read.closingMinor / 100).toFixed(2)}`
  const pages = rule.fixtures[0]!.pages.map((page) => page.map((word) => (word.text.endsWith(net) ? { ...word, text: word.text.replace(net, '-1.00') } : word)))
  expect(rule.read(await pagesOf(pages))).toBe('Page 1: the printed net balance is not the surplus less the principal outstanding.')
})

test('an Overdraft loan statement with a dated line that is no row is refused, naming the page (TXN-26)', async () => {
  const rule = ruleOf('icici.overdraft-statement')
  const stray: Placed = { x: 40.9, y: 300, text: '15-11-2026' }
  expect(rule.read(await pagesOf([[...rule.fixtures[0]!.pages[0]!, stray]]))).toBe('Page 1: a dated line was not read as a row.')
})

test('an Overdraft loan statement whose rows lost their dates is refused, not read without them (review finding 8)', async () => {
  const rule = ruleOf('icici.overdraft-statement')
  // Both of the month's interest rows, as if their dates had not come out of the PDF.
  const pages = rule.fixtures[0]!.pages.map((page) => page.filter((word) => !(word.text === '01-12-2026' || word.text === '02-12-2026')))
  expect(rule.read(await pagesOf(pages))).toBe('Page 1: a line of the table was not read as a row.')
})

test('an Overdraft loan statement whose month\'s interest is not one charge and one collection of the printed amount on its last day is refused (review finding 8)', async () => {
  const rule = ruleOf('icici.overdraft-statement')
  expect(rule.read(await pagesOf(altered(rule.fixtures[0]!.pages, '13273.97', '13273.98')))).toBe('Page 1: the month\'s interest is not one charge and one collection of the printed amount.')
})
