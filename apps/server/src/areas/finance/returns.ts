// HLD-17: cost basis and XIRR, worked out in code from investment Transactions. Units are exact decimals and money is whole
// minor units in the Home currency (each converted at its own day's rate before it gets here); nothing is guessed: units no
// Transaction explains, and units whose cost was never stated, are counted and said, and no return is shown for them.

/** Money paid in (below zero) or got back (above zero) on a day, in minor units. */
export interface Flow {
  day: string
  minor: number
}

/**
 * What happened to one Instrument in one Account. `buy`/`sell`: units for money; `in`/`out`: units moved with no money stated
 * (a demat credit or debit); `dividend`: money with no units; `opening`: a Member's cost for the units held before the oldest
 * Transaction. `minor` is null when no amount is known.
 */
export interface Movement {
  day: string
  kind: 'buy' | 'sell' | 'in' | 'out' | 'dividend' | 'opening'
  units: string
  minor: number | null
}

/** Why a figure is not shown, as a declared value: each screen or tool says it in its own words (Ask's carry no figures). */
export type Why = 'unsquared' | 'unknown-cost' | 'no-value' | 'incomplete' | 'too-large' | 'one-day' | 'one-way' | 'several-rates' | 'beyond' | 'gap' | 'unchecked'

/** A figure, or why it is not shown, in words fit to show and as its code (HLD-17): never a number standing in for "not known". */
export type Stated<T> = T | { not: string; because: Why }

export interface Returns {
  /** What the units still held cost, as far as it is known, and how many of them have no known cost (null: none). */
  cost: Stated<{ minor: number; unknownUnits: string | null }>
  /** Value less cost, only when every unit's cost is known. */
  gain: Stated<{ minor: number }>
  /** The annual rate (0.1 is 10%), only when every flow is known and one rate alone fits. */
  xirr: Stated<{ rate: number }>
  /** The units held before the first Transaction, which a Member may give one cost for, and the day they must be dated before (null: no Transaction yet). */
  opening: { units: string; before: string | null } | null
}

// Units as integers at this many places: more than any statement or email prints (review finding 12).
const SCALE = 30

/** An exact decimal as an integer at SCALE places; units finer than that are refused. */
export function scaled(text: string): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text.replaceAll(',', ''))
  if (!match || (match[2] ?? '').length > SCALE) throw new Error('Not a number of units.')
  return BigInt(match[1]! + (match[2] ?? '').padEnd(SCALE, '0'))
}

/** An integer at SCALE places written back as the shortest exact decimal. */
export function decimal(n: bigint): string {
  const text = n.toString().padStart(SCALE + 1, '0')
  const fraction = text.slice(-SCALE).replace(/0+$/, '')
  return fraction ? `${text.slice(0, -SCALE)}.${fraction}` : text.slice(0, -SCALE)
}

/** `cost × part / whole`, rounded once, halves away from zero (all three are not negative). */
const share = (cost: bigint, part: bigint, whole: bigint) => (2n * cost * part + whole) / (2n * whole)

const DAY_MS = 86_400_000
const yearsBetween = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS / 365

/** The solver's bounds: from a total loss to a hundredfold gain a year. Past them, no rate is said. */
const LOWEST = -0.9999
const HIGHEST = 100

/**
 * The XIRR of dated flows (365-day years). Flows on one day are one flow. One rate alone fits only when, in time order, the
 * flows change sign once (Descartes' rule of signs, which holds for these sums of powers): otherwise none is said. Found by
 * bisection between fixed bounds, so it always ends.
 */
export function xirr(flows: readonly Flow[]): Stated<{ rate: number }> {
  const byDay = new Map<string, number>()
  for (const flow of flows) byDay.set(flow.day, (byDay.get(flow.day) ?? 0) + flow.minor)
  const days = [...byDay].filter(([, minor]) => minor !== 0).sort(([a], [b]) => a.localeCompare(b))
  if (days.length < 2) return { not: 'All its money moved on one day, so there is no rate to work out.', because: 'one-day' }
  const signs = days.map(([, minor]) => Math.sign(minor))
  const changes = signs.slice(1).filter((sign, i) => sign !== signs[i]).length
  if (changes === 0) return { not: 'Money only went one way, so there is no rate to work out.', because: 'one-way' }
  if (changes > 1) return { not: 'Money went in and out more than once, so more than one rate can fit; none is shown.', because: 'several-rates' }
  const timed = days.map(([day, minor]) => ({ t: yearsBetween(days[0]![0], day), minor }))
  const npv = (r: number) => timed.reduce((sum, flow) => sum + flow.minor / (1 + r) ** flow.t, 0)
  let [low, high] = [LOWEST, HIGHEST]
  let atLow = npv(low)
  const atHigh = npv(high)
  if (!Number.isFinite(atLow) || !Number.isFinite(atHigh) || Math.sign(atLow) === Math.sign(atHigh)) return { not: 'Its rate is past a total loss or a hundredfold gain a year, so it is not shown.', because: 'beyond' }
  for (let i = 0; i < 200 && high - low > 1e-12; i++) {
    const mid = (low + high) / 2
    const atMid = npv(mid)
    if (Math.sign(atMid) === Math.sign(atLow)) [low, atLow] = [mid, atMid]
    else high = mid
  }
  return { rate: (low + high) / 2 }
}

/** Units held before the first Movement: what is held, less what the Movements add. Below zero, they cannot be squared. */
const beforeOf = (movements: readonly Movement[], held: string) =>
  scaled(held) - movements.reduce((sum, m) => sum + (m.kind === 'buy' || m.kind === 'in' ? scaled(m.units) : m.kind === 'sell' || m.kind === 'out' ? -scaled(m.units) : 0n), 0n)

/** The units no Movement explains, as an exact decimal, that a Member may give a cost for; null when there are none. */
export function unexplained(movements: readonly Movement[], held: string): string | null {
  const before = beforeOf(movements, held)
  return before > 0n ? decimal(before) : null
}

const isSafe = (n: bigint) => n <= BigInt(Number.MAX_SAFE_INTEGER) && n >= -BigInt(Number.MAX_SAFE_INTEGER)

/**
 * HLD-17: cost basis and return of `held` units worth `valueMinor` today, from the Instrument's Movements in one Account.
 * Units sold or moved out are taken oldest first. The units held before the first Movement (what is held, less what the
 * Movements add) are one lot, with no known cost unless a Member's `opening` cost is for exactly that many.
 */
export function returnsOf(movements: readonly Movement[], held: string, valueMinor: number | null, today: string): Returns {
  const sorted = [...movements].sort((a, b) => a.day.localeCompare(b.day))
  const before = beforeOf(sorted, held)
  if (before < 0n) {
    const not = { not: 'Its Transactions add up to more units than it holds, so nothing is worked out from them.', because: 'unsquared' as const }
    return { cost: not, gain: not, xirr: not, opening: null }
  }
  const first = sorted.find((m) => m.kind !== 'opening')?.day ?? null
  const opening = before > 0n ? { units: decimal(before), before: first } : null
  const given = sorted.find((m) => m.kind === 'opening' && scaled(m.units) === before && m.minor !== null)

  // Lots, oldest first: units and their cost (null: not known).
  const lots: { units: bigint; cost: bigint | null }[] = before > 0n ? [{ units: before, cost: given ? BigInt(given.minor!) : null }] : []
  const flows: Flow[] = given && before > 0n ? [{ day: given.day, minor: -given.minor! }] : []
  let complete = before === 0n || given !== undefined
  for (const m of sorted) {
    if (m.kind === 'opening') continue
    if (m.kind === 'dividend') {
      if (m.minor === null) complete = false
      else flows.push({ day: m.day, minor: m.minor })
      continue
    }
    const units = scaled(m.units)
    if (m.kind === 'buy' || m.kind === 'in') {
      lots.push({ units, cost: m.minor === null ? null : BigInt(m.minor) })
      if (m.minor === null) complete = false
      else flows.push({ day: m.day, minor: -m.minor })
      continue
    }
    // A sale or a move out: oldest lots first. A sale's own amount is money back; a move out's is not known.
    if (m.minor === null) complete = false
    else flows.push({ day: m.day, minor: m.minor })
    let left = units
    while (left > 0n && lots.length) {
      const lot = lots[0]!
      const taken = left < lot.units ? left : lot.units
      if (lot.cost === null) complete = false
      if (taken === lot.units) lots.shift()
      else {
        lot.cost = lot.cost === null ? null : lot.cost - share(lot.cost, taken, lot.units)
        lot.units -= taken
      }
      left -= taken
    }
  }

  const unknown = lots.filter((lot) => lot.cost === null).reduce((sum, lot) => sum + lot.units, 0n)
  const cost = lots.reduce((sum, lot) => sum + (lot.cost ?? 0n), 0n)
  const paid = flows.reduce((sum, flow) => sum + BigInt(flow.minor < 0 ? -flow.minor : flow.minor), 0n)
  if (!isSafe(cost) || !isSafe(paid)) {
    const too = { not: 'Too large to work out exactly.', because: 'too-large' as const }
    return { cost: too, gain: too, xirr: too, opening }
  }
  if (unknown > 0n) {
    const units = decimal(unknown)
    return { cost: { minor: Number(cost), unknownUnits: units }, gain: { not: `Cost not known for ${units} units, so no gain is shown.`, because: 'unknown-cost' }, xirr: { not: `Cost not known for ${units} units, so no return is shown.`, because: 'unknown-cost' }, opening }
  }
  if (valueMinor === null) {
    const not = { not: 'It has no value to set its cost against.', because: 'no-value' as const }
    return { cost: { minor: Number(cost), unknownUnits: null }, gain: not, xirr: not, opening }
  }
  const gain = BigInt(valueMinor) - cost
  if (!isSafe(gain)) {
    const too = { not: 'Too large to work out exactly.', because: 'too-large' as const }
    return { cost: { minor: Number(cost), unknownUnits: null }, gain: too, xirr: too, opening }
  }
  return {
    cost: { minor: Number(cost), unknownUnits: null },
    gain: { minor: Number(gain) },
    xirr: complete ? xirr([...flows, { day: today, minor: valueMinor }]) : { not: 'Some of the money that went in or out is not known, so no return is shown.', because: 'incomplete' },
    opening,
  }
}
