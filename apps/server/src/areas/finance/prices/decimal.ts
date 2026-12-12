// Exact decimals as text (units, prices, rates): worked out in BigInt, so nothing is rounded by floating point (HLD-16).

const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/

/** A decimal as an integer and its scale: `'12.340'` is 12340 at scale 3. */
function parts(text: string): { digits: bigint; scale: number } {
  const match = DECIMAL.exec(text.trim())
  if (!match) throw new Error(`Not a decimal: ${text}`)
  const fraction = match[3] ?? ''
  return { digits: BigInt(`${match[1]}${match[2]}${fraction}`), scale: fraction.length }
}

/** `n / 10^scale` rounded to a whole number, halves away from zero. */
function rounded(n: bigint, scale: number): bigint {
  const unit = 10n ** BigInt(scale)
  const magnitude = (2n * (n < 0n ? -n : n) + unit) / (2n * unit)
  return n < 0n ? -magnitude : magnitude
}

/** An integer at a scale, written as a decimal: 12340 at scale 3 is `'12.340'`. */
function written(n: bigint, scale: number): string {
  if (scale === 0) return n.toString()
  const text = (n < 0n ? -n : n).toString().padStart(scale + 1, '0')
  return `${n < 0n ? '-' : ''}${text.slice(0, -scale)}.${text.slice(-scale)}`
}

/** The exact product of decimals. */
export function product(...factors: string[]): string {
  const { digits, scale } = factors.map(parts).reduce((a, b) => ({ digits: a.digits * b.digits, scale: a.scale + b.scale }), { digits: 1n, scale: 0 })
  return written(digits, scale)
}

/** `a / b` to `places` decimals, halves away from zero. */
export function quotient(a: string, b: string, places: number): string {
  const x = parts(a)
  const y = parts(b)
  if (y.digits === 0n) throw new Error('Division by zero.')
  // (x / 10^xs) / (y / 10^ys) at scale `places` is x * 10^(places + ys) / (y * 10^xs).
  const n = x.digits * 10n ** BigInt(places + y.scale)
  const d = y.digits * 10n ** BigInt(x.scale)
  const negative = n < 0n !== d < 0n
  const magnitude = (2n * (n < 0n ? -n : n) + (d < 0n ? -d : d)) / (2n * (d < 0n ? -d : d))
  return written(negative ? -magnitude : magnitude, places)
}

/** Minor units (hundredths) of a decimal amount of major units, halves away from zero. */
export function minorOf(amount: string): number {
  const { digits, scale } = parts(amount)
  return Number(rounded(digits * 100n, scale))
}

/** The product of `times` divided by `per`, rounded once to a whole number, halves away from zero; exact for any size. */
export function roundedOnce(times: string[], per: string): bigint {
  const top = times.map(parts).reduce((a, b) => ({ digits: a.digits * b.digits, scale: a.scale + b.scale }), { digits: 1n, scale: 0 })
  const bottom = parts(per)
  if (bottom.digits === 0n) throw new Error('Division by zero.')
  // (top / 10^ts) / (bottom / 10^bs) = top * 10^bs / (bottom * 10^ts)
  const n = top.digits * 10n ** BigInt(bottom.scale)
  const d = bottom.digits * 10n ** BigInt(top.scale)
  const negative = n < 0n !== d < 0n
  const [an, ad] = [n < 0n ? -n : n, d < 0n ? -d : d]
  const magnitude = (2n * an + ad) / (2n * ad)
  return negative ? -magnitude : magnitude
}

/** A whole number of minor units as a number, or null when no number holds it exactly (HLD-16). */
export const safeMinor = (value: bigint): number | null => (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null)
