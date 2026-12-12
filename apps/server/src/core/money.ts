/**
 * Minor units (TXN-29: hundredths) as a grouped decimal with no sign, worked out as text so no amount is ever rounded by
 * floating point: Indian grouping (12,50,000.00) for INR only, Western (1,250,000.00) for any other currency. The app's
 * `money()` groups the same way (final review, health 15).
 */
export function grouped(minor: number, currency: string): string {
  const digits = String(Math.abs(minor)).padStart(3, '0')
  const whole = new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US').format(BigInt(digits.slice(0, -2)))
  return `${whole}.${digits.slice(-2)}`
}
