import { expect, test } from 'vitest'
import { totalled, type Rates } from './spending.ts'

// TXN-29, TXN-30: totals in the Home currency.

const card = { id: 'made-up-card', name: 'Made-up card' }
// Made-up rates: rupees for one dollar, a different one each day.
const rates: Rates = (currency, date) => (currency === 'USD' ? ({ '2026-11-02': 83.5, '2026-11-20': 84.25 }[date] ?? null) : null)

test('a USD amount is converted at its own date\'s rate in an INR total (acceptance 11)', () => {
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
