import { expect, test } from 'vitest'
import { createFigures, unshown } from './figures.ts'

// ASK-11 (review findings 7, 8): an answer may hold only the figures its tool results declared, as the server wrote them.
// Every value here is made up.

/** Figures as a tool declares them, by kind. */
function declared({ amounts = [] as [number, string][], counts = [] as number[], percents = [] as number[], dates = [] as string[] }) {
  const figures = createFigures()
  for (const [minor, currency] of amounts) figures.amount(minor, currency)
  for (const n of counts) figures.count(n)
  for (const p of percents) figures.percent(p)
  for (const d of dates) figures.date(d)
  return figures
}

test('amounts are written as the Member reads them: Indian grouping for INR, the sign before the currency', () => {
  const figures = createFigures()
  expect(figures.amount(1_25_000_00, 'INR')).toBe('₹1,25,000.00')
  expect(figures.amount(-50_00, 'INR')).toBe('-₹50.00')
  expect(figures.amount(1_000_00, 'USD')).toBe('USD 1,000.00')
  expect(figures.percent(12.5)).toBe('12.5%')
})

test('an answer of declared figures, copied as given or by value, is shown', () => {
  const figures = declared({ amounts: [[1_000_00, 'INR'], [1_25_000_00, 'INR'], [-50_00, 'INR']], counts: [3], dates: ['2026-12-05', '2026-12-31'] })
  expect(unshown('Person A spent ₹1,000.00 and ₹1,25,000 in 3 Transactions, with a refund of -₹50.00, on 5 December 2026 and 2026-12-31, in December 2026 and in 2026.', figures, [])).toEqual([])
  expect(unshown('Rs. 1000 and INR 125000.00 on December 5, 2026.', figures, [])).toEqual([])
})

const notShown: [string, string, Parameters<typeof declared>[0]][] = [
  ['a refund turned into a payment', 'You got back ₹50.00.', { amounts: [[-50_00, 'INR']] }],
  ['an amount in another currency', 'You spent $500.00.', { amounts: [[500_00, 'INR']] }],
  ['a percentage no tool computed', 'That is 12% of it.', { amounts: [[500_00, 'INR']], counts: [12] }],
  ['a percentage that differs', 'That is 12.6% of it.', { percents: [12.5] }],
  ['an amount from a year', 'You spent ₹2,026.', { dates: ['2026-12-01'] }],
  ['an amount from a count', 'You spent ₹3.', { counts: [3] }],
  ['a number with no kind', 'You spent 1,000.00.', { amounts: [[1_000_00, 'INR']] }],
  ['a rounded amount', 'You spent about ₹12.', { amounts: [[12_49, 'INR']], counts: [12] }],
  ['a scale word', 'You spent ₹1.25 lakh.', { amounts: [[1_25, 'INR']] }],
  ['a scale letter', 'You spent ₹2k.', { amounts: [[2_00, 'INR']] }],
  ['a crore', 'Nearly 1.25 crore.', { counts: [1] }],
  ['a number in words', 'You spent two thousand rupees.', {}],
  ['a teen in words', 'Fifteen Payees got paid.', {}],
  ['a day no result gave', 'On 6 December 2026.', { dates: ['2026-12-05'] }],
  ['a date no result gave', 'On 2026-12-06.', { dates: ['2026-12-05'] }],
]

test.each(notShown)('%s is not shown', (_case, answer, figures) => {
  expect(unshown(answer, declared(figures), []).length).toBeGreaterThan(0)
})

test('digits in a label, a Payee name or a masked Account ending are no figure, and the label itself may be copied', () => {
  const labels = ['Made-up savings XXXX9914', 'Shop 2500', 'Hundred Club']
  const figures = declared({ amounts: [[100_00, 'INR']] })
  expect(unshown('Made-up savings XXXX9914 paid ₹100.00 to Shop 2500 for the Hundred Club.', figures, labels)).toEqual([])
  expect(unshown('Made-up savings XXXX9914 paid ₹9,914.', figures, labels).length).toBeGreaterThan(0)
  expect(unshown('Shop 2500 got ₹2,500.', figures, labels).length).toBeGreaterThan(0)
})

test('an amount is written exactly, in Indian grouping for INR only and Western for any other currency, as the app writes it (final review, health 15)', () => {
  const figures = createFigures()
  expect(figures.amount(12_345_678_90, 'INR')).toBe('₹1,23,45,678.90')
  expect(figures.amount(12_345_678_90, 'USD')).toBe('USD 12,345,678.90')
  expect(figures.amount(-7, 'USD')).toBe('-USD 0.07')
  // Near the largest safe integer, no cent is lost to floating point.
  expect(figures.amount(Number.MAX_SAFE_INTEGER, 'USD')).toBe('USD 90,071,992,547,409.91')
})
