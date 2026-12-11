import { expect, test } from 'vitest'
import type { TextItem } from '../../../core/core.ts'
import { readCas } from './cas.ts'
import { cdslCas } from './cdsl-cas.ts'
import { cdslCasPages, cdslCasRead } from './cdsl-cas.fixture.ts'

/** The fixture with one piece of text changed. */
const changed = (from: string, to: string): TextItem[][] => cdslCasPages.map((page) => page.map((item) => (item.text === from ? { ...item, text: to } : item)))

test('a CDSL CAS gives each demat account\'s and each folio\'s Holdings on the statement\'s date, with the values it states (HLD-2, HLD-5)', () => {
  expect(cdslCas.recognises(cdslCasPages)).toBe(true)
  expect(cdslCas.read(cdslCasPages)).toEqual({ read: cdslCasRead })
})

test('the readers are tried in turn: a CDSL CAS is read by the CDSL reader, and a PDF that is no CAS by none (HLD-8)', () => {
  expect(readCas(cdslCasPages)).toEqual({ read: cdslCasRead })
  expect(readCas([[{ x: 50, y: 700, text: 'Made-up savings account statement' }]])).toBeUndefined()
})

test('a CAS whose holdings do not add up to the value it states is not read (HLD-10)', () => {
  expect(cdslCas.read(changed('Portfolio Value ` 4,01,169.50 as on 31-10-2026', 'Portfolio Value ` 4,01,100.00 as on 31-10-2026'))).toEqual({ unread: 'A demat account\'s holdings do not add up to its stated value.' })
  expect(cdslCas.read(changed('76,389.13', '76,389.00'))).toEqual({ unread: 'The folios do not add up to their stated total.' })
  expect(cdslCas.read(changed('4,77,558.63', '4,77,558.00'))).toEqual({ unread: 'The accounts do not add up to the statement\'s grand total.' })
})

test('a holding whose value is not its units at its price is not read', () => {
  expect(cdslCas.read(changed('54,660.00', '54,600.00'))).toEqual({ unread: 'A holding\'s value is not its units at its price.' })
})

test('a row that is not read whole is not read at all: a broken ISIN, units with no price, a page missing', () => {
  expect(cdslCas.read(changed('INE9MU101018', 'INE9MU101019'))).toMatchObject({ unread: expect.stringContaining('ISIN') })
  expect(cdslCas.read(changed('1234.5000', '1,234.x'))).toMatchObject({ unread: expect.any(String) })
  expect(cdslCas.read(cdslCasPages.filter((_, i) => i !== 4))).toMatchObject({ unread: expect.any(String) })
  expect(cdslCas.read([])).toMatchObject({ unread: expect.any(String) })
})
