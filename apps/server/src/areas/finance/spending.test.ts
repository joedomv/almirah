import { expect, test } from 'vitest'
import { totalled, type Rates } from './spending.ts'

// TXN-29, TXN-30: totals in the Home currency.

const card = { id: 'made-up-card', name: 'Made-up card' }
// Made-up rates, as exact decimals: rupees for one dollar, a different one each day.
const rates: Rates = (currency, date) => (currency === 'USD' ? ({ '2026-11-02': '83.5', '2026-11-20': '84.25' }[date] ?? null) : null)

test("a USD amount is converted at its own date's rate in an INR total (acceptance 11)", () => {
  const spent = [
    { amountMinor: 10_00, currency: 'USD', date: '2026-11-02', group: card },
    { amountMinor: 10_00, currency: 'USD', date: '2026-11-20', group: card },
    { amountMinor: 500_00, currency: 'INR', date: '2026-11-20', group: card },
  ]
  // $10 at ₹83.50 and $10 at ₹84.25, plus ₹500.
  expect(totalled(spent, 'INR', rates)).toEqual({ currency: 'INR', totalMinor: 835_00 + 842_50 + 500_00, groups: [{ ...card, amountMinor: 2_177_50 }], unconverted: [] })
})

test('a day with no rate leaves that amount out of the total, listed by currency', () => {
  const spent = [{ amountMinor: 7_00, currency: 'USD', date: '2026-11-03', group: card }]
  expect(totalled(spent, 'INR', rates)).toMatchObject({ totalMinor: 0, groups: [], unconverted: [{ currency: 'USD', amountMinor: 7_00 }] })
})

test('a purchase and its full refund convert to amounts that cancel: halves round away from zero either way (TXN-30, finding 14)', () => {
  // One cent at ₹83.50 is 83.5 paise, which rounds to 84 paise, and its refund to -84.
  const spent = [
    { amountMinor: 1, currency: 'USD', date: '2026-11-02', group: card },
    { amountMinor: -1, currency: 'USD', date: '2026-11-02', group: card },
  ]
  expect(totalled(spent, 'INR', rates).totalMinor).toBe(0)
  expect(totalled([spent[1]!], 'INR', rates).totalMinor).toBe(-84)
})

test('a rate is applied exactly, never through floating point (finding 14)', () => {
  // 100 at 1.005 is exactly 100.5, which rounds to 101; in floating point it falls just short of 100.5.
  const odd: Rates = () => '1.005'
  expect(totalled([{ amountMinor: 100, currency: 'EUR', date: '2026-11-02', group: card }], 'INR', odd).totalMinor).toBe(101)
})
