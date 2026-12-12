import { expect, test } from 'vitest'
import { money, toMinor } from './money'

test('a typed amount becomes whole minor units, with no rounding (TXN-29)', () => {
  expect(toMinor('1,250.5')).toBe(125_050)
  expect(toMinor('0.07')).toBe(7)
  expect(toMinor(' 12 ')).toBe(1_200)
  expect(toMinor('1139.99')).toBe(113_999)
  expect(toMinor('-40')).toBe(-4_000)
})

test.each(['', 'twelve', '1.234', '1.2.3', '12abc'])('"%s" is not an amount', (typed) => {
  expect(toMinor(typed)).toBeNull()
})

test('an amount is shown with its currency code and both decimal places', () => {
  expect(money(125_000_000, 'INR')).toBe('INR 12,50,000.00')
  expect(money(7, 'USD')).toBe('USD 0.07')
  expect(money(-113_999, 'INR')).toBe('-INR 1,139.99')
})

test('an amount is grouped the Indian way for INR only, the Western way for any other currency, exactly, as Ask writes it (final review, health 15)', () => {
  expect(money(12_345_678_90, 'INR')).toBe('INR 1,23,45,678.90')
  expect(money(12_345_678_90, 'USD')).toBe('USD 12,345,678.90')
  expect(money(Number.MAX_SAFE_INTEGER, 'USD')).toBe('USD 90,071,992,547,409.91')
})
