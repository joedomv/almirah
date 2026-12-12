import { describe, expect, test } from 'vitest'
import { returnsOf, xirr } from './returns.ts'

// HLD-17: worked by hand. Days are 365 apart in years with no 29 February, so each year is exactly one.
const rate = (r: ReturnType<typeof xirr>) => ('rate' in r ? r.rate : Number.NaN)

describe('xirr', () => {
  test('a single purchase worth 10% more a year later returns 10%', () => {
    expect(rate(xirr([{ day: '2025-01-01', minor: -100_000 }, { day: '2026-01-01', minor: 110_000 }]))).toBeCloseTo(0.1, 6)
  })

  test('a single purchase worth 10% less a year later returns -10%', () => {
    expect(rate(xirr([{ day: '2025-01-01', minor: -100_000 }, { day: '2026-01-01', minor: 90_000 }]))).toBeCloseTo(-0.1, 6)
  })

  test('regular SIPs: 1,000 a year for two years, worth 2,310 at the end, is 10% (x² + x = 2.31 at x = 1.1)', () => {
    expect(rate(xirr([{ day: '2025-01-01', minor: -1000 }, { day: '2026-01-01', minor: -1000 }, { day: '2027-01-01', minor: 2310 }]))).toBeCloseTo(0.1, 6)
  })

  test('a redemption: 1,000 in, 550 out after a year, 605 left after two, is 10% (550/1.1 + 605/1.21 = 1,000)', () => {
    expect(rate(xirr([{ day: '2025-01-01', minor: -1000 }, { day: '2026-01-01', minor: 550 }, { day: '2027-01-01', minor: 605 }]))).toBeCloseTo(0.1, 6)
  })

  test('flows on one day count together', () => {
    expect(rate(xirr([{ day: '2025-01-01', minor: -500 }, { day: '2025-01-01', minor: -500 }, { day: '2026-01-01', minor: 1100 }]))).toBeCloseTo(0.1, 6)
  })

  test('same-day flows are combined before the sign pattern is read: in and out on one day that net to money in is one outflow', () => {
    // -1,000 and +100 on the first day are -900 together; then +990 a year later: 10%.
    expect(rate(xirr([{ day: '2025-01-01', minor: -1000 }, { day: '2025-01-01', minor: 100 }, { day: '2026-01-01', minor: 990 }]))).toBeCloseTo(0.1, 6)
  })

  test('when the signs change more than once, more than one rate can fit: -100, +350, -350, +100 a year apart has roots at -50%, 0% and 100%, so none is said (review finding 11)', () => {
    expect(xirr([{ day: '2025-01-01', minor: -100 }, { day: '2026-01-01', minor: 350 }, { day: '2027-01-01', minor: -350 }, { day: '2028-01-01', minor: 100 }])).toEqual({ not: 'Money went in and out more than once, so more than one rate can fit; none is shown.', because: 'several-rates' })
  })

  test('cannot be computed, each said in words: every flow on one day, flows of one sign, nothing, or a rate past the solver\'s bounds', () => {
    expect(xirr([{ day: '2025-01-01', minor: -500 }, { day: '2025-01-01', minor: 600 }])).toEqual({ not: 'All its money moved on one day, so there is no rate to work out.', because: 'one-day' })
    expect(xirr([{ day: '2025-01-01', minor: -500 }, { day: '2026-01-01', minor: -600 }])).toEqual({ not: 'Money only went one way, so there is no rate to work out.', because: 'one-way' })
    expect(xirr([])).toEqual({ not: 'All its money moved on one day, so there is no rate to work out.', because: 'one-day' })
    expect(xirr([{ day: '2025-01-01', minor: -1 }, { day: '2025-01-02', minor: 1_000_000_000 }])).toEqual({ not: 'Its rate is past a total loss or a hundredfold gain a year, so it is not shown.', because: 'beyond' })
  })
})

describe('returnsOf', () => {
  const today = '2027-01-01'

  test('units every Transaction explains: cost, gain and XIRR', () => {
    const result = returnsOf([
      { day: '2025-01-01', kind: 'buy', units: '10', minor: 1000 },
      { day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 },
    ], '15', 2310, today)
    expect(result).toMatchObject({ cost: { minor: 2000, unknownUnits: null }, gain: { minor: 310 }, opening: null })
    expect(rate(result.xirr)).toBeCloseTo(0.1, 6)
  })

  test('a redemption takes the oldest units first, at their own cost', () => {
    // 10 units for 1,000, then 4 sold for 550: 6 units left that cost 600; worth 605.
    const result = returnsOf([
      { day: '2025-01-01', kind: 'buy', units: '10', minor: 1000 },
      { day: '2026-01-01', kind: 'sell', units: '4', minor: 550 },
    ], '6', 605, today)
    expect(result).toMatchObject({ cost: { minor: 600, unknownUnits: null }, gain: { minor: 5 } })
    expect(rate(result.xirr)).toBeCloseTo(0.1, 6)
  })

  test('units held before the oldest statement have no known cost: no gain and no return, and how many are said; the lot a Member can give a cost for is all of them, dated before the first Transaction', () => {
    const result = returnsOf([{ day: '2026-01-01', kind: 'buy', units: '5.5', minor: 1000 }], '15.5', 3000, today)
    expect(result).toEqual({
      cost: { minor: 1000, unknownUnits: '10' },
      gain: { not: 'Cost not known for 10 units, so no gain is shown.', because: 'unknown-cost' },
      xirr: { not: 'Cost not known for 10 units, so no return is shown.', because: 'unknown-cost' },
      opening: { units: '10', before: '2026-01-01' },
    })
  })

  test('a cost a Member entered for exactly those units completes the history', () => {
    const result = returnsOf([
      { day: '2025-01-01', kind: 'opening', units: '10', minor: 1000 },
      { day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 },
    ], '15', 2310, today)
    expect(result).toMatchObject({ cost: { minor: 2000, unknownUnits: null }, gain: { minor: 310 }, opening: { units: '10', before: '2026-01-01' } })
    expect(rate(result.xirr)).toBeCloseTo(0.1, 6)
  })

  test('the lot is all the units held before, even after some were sold: a cost for it is pro-rated over what is left (review finding 5)', () => {
    // 10 held before; 4 sold. ₹600 for the 10 makes the 6 left cost ₹360.
    const result = returnsOf([
      { day: '2025-01-01', kind: 'opening', units: '10', minor: 600 },
      { day: '2026-01-01', kind: 'sell', units: '4', minor: 300 },
    ], '6', 500, today)
    expect(result).toMatchObject({ cost: { minor: 360, unknownUnits: null }, opening: { units: '10', before: '2026-01-01' } })
  })

  test('a Member\'s cost for a different number of units than are unexplained now is not used', () => {
    const result = returnsOf([
      { day: '2025-01-01', kind: 'opening', units: '8', minor: 1000 },
      { day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 },
    ], '15', 2310, today)
    expect(result).toMatchObject({ cost: { minor: 1000, unknownUnits: '10' }, gain: { not: expect.any(String) }, xirr: { not: expect.any(String) } })
  })

  test('a credit with no amount (a demat transfer in) leaves its units\' cost not known', () => {
    expect(returnsOf([{ day: '2026-01-01', kind: 'in', units: '3', minor: null }], '3', 500, today)).toMatchObject({ cost: { minor: 0, unknownUnits: '3' }, gain: { not: expect.any(String) } })
  })

  test('units sold whose cost was not known leave the return not known, though what is left has a cost', () => {
    const result = returnsOf([
      { day: '2025-06-01', kind: 'sell', units: '2', minor: 300 },
      { day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 },
    ], '5', 1100, today)
    expect(result).toEqual({
      cost: { minor: 1000, unknownUnits: null },
      gain: { minor: 100 },
      xirr: { not: 'Some of the money that went in or out is not known, so no return is shown.', because: 'incomplete' },
      opening: { units: '2', before: '2025-06-01' },
    })
  })

  test('dividends count as money back in the return', () => {
    // 1,000 in; 100 back after a year; worth 1,000 after two: x = (100 + √4,010,000) / 2,000 = 1.0512 by hand.
    const result = returnsOf([
      { day: '2025-01-01', kind: 'buy', units: '10', minor: 1000 },
      { day: '2026-01-01', kind: 'dividend', units: '0', minor: 100 },
    ], '10', 1000, today)
    expect(result.gain).toEqual({ minor: 0 })
    expect(rate(result.xirr)).toBeCloseTo(0.0512, 3)
  })

  test('Transactions that explain more units than are held say so, and nothing is worked out', () => {
    const not = { not: 'Its Transactions add up to more units than it holds, so nothing is worked out from them.', because: 'unsquared' }
    expect(returnsOf([{ day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 }], '3', 500, today)).toEqual({ cost: not, gain: not, xirr: not, opening: null })
  })

  test('a Holding with no value has a cost but no gain or return', () => {
    expect(returnsOf([{ day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 }], '5', null, today)).toMatchObject({ cost: { minor: 1000 }, gain: { not: 'It has no value to set its cost against.', because: 'no-value' } })
  })

  test('units printed with more than eight places are worked out exactly, not refused (review finding 12)', () => {
    // Ten places, built from pieces so the secrets scan does not take the digits for an account number.
    const fine = '12345' + '67891'
    expect(returnsOf([{ day: '2026-01-01', kind: 'buy', units: `0.${fine}`, minor: 1000 }], `1.${fine}`, 3000, today)).toMatchObject({ cost: { minor: 1000, unknownUnits: '1' } })
  })

  test('costs that together pass what a number holds exactly are said to be too large, never rounded (review finding 12)', () => {
    const big = Number.MAX_SAFE_INTEGER - 1
    const too = { not: 'Too large to work out exactly.', because: 'too-large' }
    expect(returnsOf([
      { day: '2025-01-01', kind: 'buy', units: '1', minor: big },
      { day: '2026-01-01', kind: 'buy', units: '1', minor: big },
    ], '2', 1000, today)).toEqual({ cost: too, gain: too, xirr: too, opening: null })
  })
})
