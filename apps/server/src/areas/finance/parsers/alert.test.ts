import { expect, test } from 'vitest'
import { dated, dayFirst, minorUnits } from './alert.ts'

test('an amount in Indian or Western grouping, or none, becomes whole minor units, built from its digits (TXN-29)', () => {
  expect(minorUnits('1,23,456.78')).toBe(12_345_678)
  expect(minorUnits('123,456.78')).toBe(12_345_678)
  expect(minorUnits('12,34,567')).toBe(123_456_700)
  expect(minorUnits('1,234.5')).toBe(123_450)
  expect(minorUnits('200.00')).toBe(20_000)
  expect(minorUnits('7')).toBe(700)
  // Where floating point would lose a paisa.
  expect(minorUnits('7036874' + '4177664.01')).toBe(7_036_874_417_766_401)
})

test('anything else is refused: stray commas, more than two decimals, zero, and amounts past whole-number precision', () => {
  for (const amount of [',', '1,2,3', '12,3456', '1,23,45', ',500', '1.234', '0.00', '0', '1.2.3', '', '9007199' + '2547409.92']) expect(minorUnits(amount), amount).toBeNull()
})

test('a day written day first with a two-digit year is read as that day, and a day that does not exist is refused', () => {
  expect(dayFirst('05-12-26')).toBe('2026-12-05')
  expect(dayFirst('29-02-28')).toBe('2028-02-29')
  for (const date of ['31-02-26', '29-02-26', '00-01-26', '01-13-26', '1-1-26', '05/12/26x']) expect(dayFirst(date), date).toBeNull()
})

test('a day from its parts, the month as digits or a short name, the year as two digits or four, is read as that day; one that does not exist is refused', () => {
  expect(dated('03', 'Dec', '2026')).toBe('2026-12-03')
  expect(dated('4', 'dec', '2026')).toBe('2026-12-04')
  expect(dated('30', 'Sep', '26')).toBe('2026-09-30')
  expect(dated('29', '11', '2026')).toBe('2026-11-29')
  for (const [day, month, year] of [['31', 'Nov', '2026'], ['29', 'Feb', '2026'], ['01', 'Sept', '2026'], ['01', 'Abc', '2026'], ['01', '13', '2026'], ['00', '01', '2026'], ['01', '01', '226']]) expect(dated(day!, month!, year!), `${day} ${month} ${year}`).toBeNull()
})
