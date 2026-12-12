import type { AccountKind, IdentifierType } from '../schema/tables.ts'

export interface Identifier {
  type: IdentifierType
  value: string
  /**
   * The alert shows only these last digits, fewer than an identifier has (ICICI's `XX123`): they may end any of several
   * identifiers, so a Member picks the Account, and the digits are remembered on it (TXN-3, TXN-9).
   */
  partial?: true
}

/** What Finance reads from an alert: the fields of a Capture of a `finance.alert.*` kind (CAP-17). */
export interface AlertFields {
  /** The institution, as Accounts name it: with the identifier, it says which Account the alert is about (TXN-6). */
  institution: string
  /** Null when the alert names no account (TXN-9). */
  identifier: Identifier | null
  /** The kind a proposed Account starts as, until its Member confirms it (TXN-8). */
  accountKind: AccountKind
  direction: 'debit' | 'credit'
  /** Whole minor units (TXN-29). Null when the alert's amount could not be read: the Capture goes to Review. */
  amountMinor: number | null
  currency: string
  /** The day, as `YYYY-MM-DD`. Null when the alert's date does not exist: the Capture goes to Review. */
  date: string | null
  /** The other side, as the alert writes it. The Payee is found from it later (#50). */
  description: string | null
  reference: string | null
  /**
   * The standing instruction, e-mandate or NACH mandate it was paid or will be paid under (its SI id, Mandate ID or UMRN): it
   * names every payment of one Bill, so it suggests the Bill and matches its Cycles (CAT-17, CAT-24). Never a reference (TXN-10).
   */
  instruction?: string
  /** Paid by UPI: a payment to an individual's name is a payment to a person (CAT-3). */
  upi?: true
  /** The UPI handle the money went to, as the bank shows it: a merchant's says so (CAT-3). */
  vpa?: string
  /** The balance the alert states after it, in minor units: a Balance snapshot (TXN-23). */
  balanceMinor?: number
  /** A statement row's, not an alert's: it confirms the Transaction it joins or makes, and wins on amount and date (TXN-13, TXN-28). */
  statement?: true
  /**
   * A statement row's identity: its day, direction, amount, words, and which of the statement's identical rows it is. The
   * same row in an overlapping statement has the same identity, and is known as the row already loaded (#48, review finding 5).
   */
  statementRow?: string
}

// Digits grouped the Indian way (1,23,456), the Western way (123,456), or not at all; then up to two decimals.
const AMOUNT = /^(\d{1,2}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?$/

/**
 * An amount as an alert writes it, such as `1,23,456.78`, in whole minor units, built from its digits (never through
 * floating point). Null for anything else, for zero, and past what a number holds exactly: the Capture then goes to Review.
 */
export function minorUnits(amount: string): number | null {
  const match = AMOUNT.exec(amount)
  if (!match) return null
  const minor = Number(match[1]!.replace(/,/g, '') + (match[2] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null
}

/**
 * A balance an alert states (TXN-23), as a field to spread into its fields: none when it cannot be read, so the alert still
 * makes its Transaction. Zero is a balance, unlike an amount.
 */
export function balanceOf(text: string): { balanceMinor?: number } {
  const minor = text === '0.00' ? 0 : minorUnits(text)
  return minor === null ? {} : { balanceMinor: minor }
}

/** A day written day first with a two-digit year, as Indian banks do: `05-12-26` is 2026-12-05. Null for a day that does not exist. */
export function dayFirst(date: string): string | null {
  const match = /^(\d{2})[-/](\d{2})[-/](\d{2})$/.exec(date)
  return match ? dated(match[1]!, match[2]!, match[3]!) : null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * A day from the parts an alert writes it in, in whatever order: the month as digits or a short name (`Dec`), the year as
 * two digits or four. Null for a day that does not exist.
 */
export function dated(day: string, month: string, year: string): string | null {
  if (!/^\d{1,2}$/.test(day) || !/^\d{2}(\d{2})?$/.test(year)) return null
  const m = /^\d{1,2}$/.test(month) ? Number(month) : MONTHS.indexOf(month.toLowerCase()) + 1
  const [d, y] = [Number(day), Number(year.length === 2 ? `20${year}` : year)]
  const at = new Date(Date.UTC(y, m - 1, d))
  if (m < 1 || at.getUTCMonth() !== m - 1 || at.getUTCDate() !== d) return null
  return at.toISOString().slice(0, 10)
}

const DAY = 24 * 60 * 60_000
/** A `YYYY-MM-DD` day moved by some days, counted in UTC so the device's time zone never matters. */
export const shifted = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)
