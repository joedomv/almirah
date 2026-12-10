import { expect, test } from 'vitest'
import { unsourced } from './ask.ts'

// ASK-11: an answer may hold only numbers that appear in a tool result.

test('a number counts as in a result by its value, however it is written', () => {
  expect(unsourced('₹1,000.00 on 1 December 2026, and ₹1,00,000', ['{"total":"1000.00","from":"2026-12-01","big":"100000.00"}'])).toEqual([])
})

test('any number that is in no result is named, a part of a result\'s number included', () => {
  expect(unsourced('₹800 of ₹1,050.00, about 8 in all', ['{"total":"800.00"}'])).toEqual(['1,050.00', '8'])
})
