import { expect, test } from 'vitest'
import { minorOf, product, quotient } from './decimal.ts'

test('units times a price times a rate, in minor units, exactly and rounded once (HLD-16)', () => {
  // 0.1 * 3 is not 0.3 in floating point; here it is.
  expect(product('0.1', '3')).toBe('0.3')
  expect(product('523.456', '101.2345')).toBe('52991.8064320')
  expect(minorOf(product('523.456', '101.2345'))).toBe(5_299_181)
  // 10 USD shares at 190.125 is 1901.25 USD; at 88.1234 INR a USD, 167544.61425 INR: ₹1,67,544.61.
  expect(minorOf(product('10', '190.125', '88.1234'))).toBe(16_754_461)
  expect(minorOf('0.005')).toBe(1)
  expect(minorOf('-0.005')).toBe(-1)
})

test('a quotient to a fixed number of places, halves away from zero', () => {
  expect(quotient('96.8', '1.1', 6)).toBe('88.000000')
  expect(quotient('2', '3', 4)).toBe('0.6667')
  expect(quotient('1', '8', 2)).toBe('0.13')
  expect(quotient('-1', '8', 2)).toBe('-0.13')
})
