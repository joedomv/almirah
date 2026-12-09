// Amounts travel as whole minor units (TXN-29). v1 is INR and USD, both with two decimal places.

/** What a Member typed, such as "1,250.50", as minor units. Null when it is not an amount. */
export function toMinor(typed: string): number | null {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(typed.replace(/[,\s]/g, ''))
  if (!match) return null
  const minor = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(minor) ? (match[1] ? -minor : minor) : null
}

/** shortcut: always written the Indian way (12,50,000.00); follow the device's locale once a family outside India asks. */
export function money(amountMinor: number, currency: string): string {
  // Divided as text, so no amount is ever rounded by floating point.
  const sign = amountMinor < 0 ? '-' : ''
  const digits = String(Math.abs(amountMinor)).padStart(3, '0')
  const whole = new Intl.NumberFormat('en-IN').format(BigInt(digits.slice(0, -2)))
  return `${sign}${currency} ${whole}.${digits.slice(-2)}`
}
