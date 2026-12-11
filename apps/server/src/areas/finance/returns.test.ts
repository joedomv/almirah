import { describe, expect, test } from 'vitest'
import { returnsOf, xirr } from './returns.ts'

// HLD-17: worked by hand. Days are 365 apart in years with no 29 February, so each year is exactly one.
describe('xirr', () => {
  test('a single purchase worth 10% more a year later returns 10%', () => {
    expect(xirr([{ day: '2025-01-01', minor: -100_000 }, { day: '2026-01-01', minor: 110_000 }])).toBeCloseTo(0.1, 6)
  })

  test('a single purchase worth 10% less a year later returns -10%', () => {
    expect(xirr([{ day: '2025-01-01', minor: -100_000 }, { day: '2026-01-01', minor: 90_000 }])).toBeCloseTo(-0.1, 6)
  })

  test('regular SIPs: 1,000 a year for two years, worth 2,310 at the end, is 10% (x² + x = 2.31 at x = 1.1)', () => {
    expect(xirr([{ day: '2025-01-01', minor: -1000 }, { day: '2026-01-01', minor: -1000 }, { day: '2027-01-01', minor: 2310 }])).toBeCloseTo(0.1, 6)
  })

  test('a redemption: 1,000 in, 550 out after a year, 605 left after two, is 10% (550/1.1 + 605/1.21 = 1,000)', () => {
    expect(xirr([{ day: '2025-01-01', minor: -1000 }, { day: '2026-01-01', minor: 550 }, { day: '2027-01-01', minor: 605 }])).toBeCloseTo(0.1, 6)
  })

  test('flows on one day count together', () => {
    expect(xirr([{ day: '2025-01-01', minor: -500 }, { day: '2025-01-01', minor: -500 }, { day: '2026-01-01', minor: 1100 }])).toBeCloseTo(0.1, 6)
  })

  test('cannot be computed: every flow on one day, flows of one sign, nothing, or a rate past the solver\'s bounds', () => {
    expect(xirr([{ day: '2025-01-01', minor: -500 }, { day: '2025-01-01', minor: 600 }])).toBeNull()
    expect(xirr([{ day: '2025-01-01', minor: -500 }, { day: '2026-01-01', minor: -600 }])).toBeNull()
    expect(xirr([])).toBeNull()
    expect(xirr([{ day: '2025-01-01', minor: -1 }, { day: '2025-01-02', minor: 1_000_000_000 }])).toBeNull()
  })
})

describe('returnsOf', () => {
  const today = '2027-01-01'

  test('units every Transaction explains: cost, gain and XIRR', () => {
    const result = returnsOf([
      { day: '2025-01-01', kind: 'buy', units: '10', minor: 1000 },
      { day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 },
    ], '15', 2310, today)
    expect(result).toMatchObject({ costMinor: 2000, unknownUnits: null, gainMinor: 310 })
    expect(result.xirr).toBeCloseTo(0.1, 6)
  })

  test('a redemption takes the oldest units first, at their own cost', () => {
    // 10 units for 1,000, then 4 sold for 550: 6 units left that cost 600; worth 605.
    const result = returnsOf([
      { day: '2025-01-01', kind: 'buy', units: '10', minor: 1000 },
      { day: '2026-01-01', kind: 'sell', units: '4', minor: 550 },
    ], '6', 605, today)
    expect(result).toMatchObject({ costMinor: 600, unknownUnits: null, gainMinor: 5 })
    expect(result.xirr).toBeCloseTo(0.1, 6)
  })

  test('units held before the oldest statement have no known cost: no gain and no return, and how many are said', () => {
    const result = returnsOf([{ day: '2026-01-01', kind: 'buy', units: '5.5', minor: 1000 }], '15.5', 3000, today)
    expect(result).toEqual({ costMinor: 1000, unknownUnits: '10', gainMinor: null, xirr: null })
  })

  test('a cost a Member entered for exactly those units completes the history', () => {
    const result = returnsOf([
      { day: '2025-01-01', kind: 'opening', units: '10', minor: 1000 },
      { day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 },
    ], '15', 2310, today)
    expect(result).toMatchObject({ costMinor: 2000, unknownUnits: null, gainMinor: 310 })
    expect(result.xirr).toBeCloseTo(0.1, 6)
  })

  test('a Member\'s cost for a different number of units than are unexplained now is not used', () => {
    const result = returnsOf([
      { day: '2025-01-01', kind: 'opening', units: '8', minor: 1000 },
      { day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 },
    ], '15', 2310, today)
    expect(result).toEqual({ costMinor: 1000, unknownUnits: '10', gainMinor: null, xirr: null })
  })

  test('a credit with no amount (a demat transfer in) leaves its units\' cost not known', () => {
    expect(returnsOf([{ day: '2026-01-01', kind: 'in', units: '3', minor: null }], '3', 500, today)).toEqual({ costMinor: 0, unknownUnits: '3', gainMinor: null, xirr: null })
  })

  test('units sold whose cost was not known leave the return not known, though what is left has a cost', () => {
    const result = returnsOf([
      { day: '2025-06-01', kind: 'sell', units: '2', minor: 300 },
      { day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 },
    ], '5', 1100, today)
    // 2 units held before were sold first; the 5 bought are all that is left.
    expect(result).toEqual({ costMinor: 1000, unknownUnits: null, gainMinor: 100, xirr: null })
  })

  test('dividends count as money back in the return', () => {
    // 1,000 in; 100 back after a year; worth 1,000 after two: 1,000 = 100/x + 1,000/x²... solved by hand at x = 1.05 within 0.1%.
    const result = returnsOf([
      { day: '2025-01-01', kind: 'buy', units: '10', minor: 1000 },
      { day: '2026-01-01', kind: 'dividend', units: '0', minor: 100 },
    ], '10', 1000, today)
    expect(result.gainMinor).toBe(0)
    expect(result.xirr).toBeCloseTo(0.0512, 3)
  })

  test('Transactions that explain more units than are held say so, and nothing is worked out', () => {
    expect(returnsOf([{ day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 }], '3', 500, today)).toEqual({ costMinor: null, unknownUnits: '3', gainMinor: null, xirr: null })
  })

  test('a Holding with no value has a cost but no gain or return', () => {
    expect(returnsOf([{ day: '2026-01-01', kind: 'buy', units: '5', minor: 1000 }], '5', null, today)).toEqual({ costMinor: 1000, unknownUnits: null, gainMinor: null, xirr: null })
  })
})
