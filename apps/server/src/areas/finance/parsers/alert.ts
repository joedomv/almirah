import type { AccountKind, IdentifierType } from '../schema/tables.ts'

export interface Identifier {
  type: IdentifierType
  value: string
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

/** A day written day first with a two-digit year, as Indian banks do: `05-12-26` is 2026-12-05. Null for a day that does not exist. */
export function dayFirst(date: string): string | null {
  const match = /^(\d{2})[-/](\d{2})[-/](\d{2})$/.exec(date)
  if (!match) return null
  const [, day, month, year] = match.map(Number)
  const at = new Date(Date.UTC(2000 + year!, month! - 1, day))
  if (at.getUTCMonth() !== month! - 1 || at.getUTCDate() !== day) return null
  return at.toISOString().slice(0, 10)
}
