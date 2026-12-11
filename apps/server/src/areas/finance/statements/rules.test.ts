import { describe, expect, test } from 'vitest'
import { createPdfWork } from '../../../core/documents/pdf.ts'
import { madeUpPdf } from '../../../core/documents/made-up-pdf.ts'
import type { Placed } from '../../../core/core.ts'
import { statementRules } from './index.ts'
import { textOf } from './layout.ts'
import { addsUp, ruleFor } from './statement.ts'

const pdfs = createPdfWork()

/** A made-up statement as the server reads it: drawn into a PDF, then read back in the PDF child with its layout. */
async function pagesOf(pages: Placed[][]) {
  const opened = await pdfs.open(await madeUpPdf(pages), [], { text: true, layout: true })
  if (opened.state !== 'open' || !opened.pages) throw new Error('The made-up statement did not open.')
  return opened.pages
}

test('every statement rule has a made-up fixture and a finance.statement kind (TXN-26)', () => {
  expect(statementRules.length).toBe(5)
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
