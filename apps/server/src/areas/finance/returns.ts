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

export interface Returns {
  /** What the units still held cost, as far as it is known; null when the Transactions cannot be squared with what is held. */
  costMinor: number | null
  /** Units still held whose cost is not known, as an exact decimal; null when none. */
  unknownUnits: string | null
  /** Value less cost, only when every unit's cost is known. */
  gainMinor: number | null
  /** The annual rate (0.1 is 10%), only when every flow is known and the solver finds one. */
  xirr: number | null
}

const SCALE = 8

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
 * The XIRR of dated flows (365-day years), by bisection between fixed bounds, so it always ends; null ("cannot be computed")
 * for flows all on one day, flows of one sign, or no rate within the bounds.
 */
export function xirr(flows: readonly Flow[]): number | null {
  if (!flows.length) return null
  const first = flows.reduce((min, flow) => (flow.day < min ? flow.day : min), flows[0]!.day)
  const timed = flows.map((flow) => ({ t: yearsBetween(first, flow.day), minor: flow.minor }))
  if (timed.every((flow) => flow.t === 0)) return null
  if (!timed.some((flow) => flow.minor < 0) || !timed.some((flow) => flow.minor > 0)) return null
  const npv = (rate: number) => timed.reduce((sum, flow) => sum + flow.minor / (1 + rate) ** flow.t, 0)
  let [low, high] = [LOWEST, HIGHEST]
  let [atLow, atHigh] = [npv(low), npv(high)]
  if (!Number.isFinite(atLow) || !Number.isFinite(atHigh) || Math.sign(atLow) === Math.sign(atHigh)) return null
  for (let i = 0; i < 200 && high - low > 1e-12; i++) {
    const mid = (low + high) / 2
    const atMid = npv(mid)
    if (Math.sign(atMid) === Math.sign(atLow)) [low, atLow] = [mid, atMid]
    else [high, atHigh] = [mid, atMid]
  }
  return (low + high) / 2
}

/**
 * HLD-17: cost basis and return of `held` units worth `valueMinor` today, from the Instrument's Movements in one Account.
 * Units sold or moved out are taken oldest first. The units held before the first Movement (what is held, less what the
 * Movements add) have no known cost unless a Member's `opening` cost is for exactly that many.
 */
/** Units held before the first Movement: what is held, less what the Movements add. Below zero, they cannot be squared. */
const beforeOf = (movements: readonly Movement[], held: string) =>
  scaled(held) - movements.reduce((sum, m) => sum + (m.kind === 'buy' || m.kind === 'in' ? scaled(m.units) : m.kind === 'sell' || m.kind === 'out' ? -scaled(m.units) : 0n), 0n)

/** The units no Movement explains, as an exact decimal, that a Member may give a cost for; null when there are none. */
export function unexplained(movements: readonly Movement[], held: string): string | null {
  const before = beforeOf(movements, held)
  return before > 0n ? decimal(before) : null
}

export function returnsOf(movements: readonly Movement[], held: string, valueMinor: number | null, today: string): Returns {
  const sorted = [...movements].sort((a, b) => a.day.localeCompare(b.day))
  const before = beforeOf(sorted, held)
  if (before < 0n) return { costMinor: null, unknownUnits: held, gainMinor: null, xirr: null }
  const opening = sorted.find((m) => m.kind === 'opening' && scaled(m.units) === before && m.minor !== null)

  // Lots, oldest first: units and their cost (null: not known).
  const lots: { units: bigint; cost: bigint | null }[] = before > 0n ? [{ units: before, cost: opening ? BigInt(opening.minor!) : null }] : []
  const flows: Flow[] = opening && before > 0n ? [{ day: opening.day, minor: -opening.minor! }] : []
  let complete = before === 0n || opening !== undefined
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
  const cost = Number(lots.reduce((sum, lot) => sum + (lot.cost ?? 0n), 0n))
  if (unknown > 0n) return { costMinor: cost, unknownUnits: decimal(unknown), gainMinor: null, xirr: null }
  if (valueMinor === null) return { costMinor: cost, unknownUnits: null, gainMinor: null, xirr: null }
  return { costMinor: cost, unknownUnits: null, gainMinor: valueMinor - cost, xirr: complete ? xirr([...flows, { day: today, minor: valueMinor }]) : null }
}

