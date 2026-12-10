import type { AccountKind } from '../schema/tables.ts'

/** TXN-3: what an identifier is. */
export const identifierTypes = ['account', 'card', 'upi', 'tag'] as const
export type IdentifierType = (typeof identifierTypes)[number]

/** What Finance reads from an alert: the fields of a Capture of a `finance.alert.*` kind (CAP-17). */
export interface AlertFields {
  /** The institution, as Accounts name it: with the identifier, it says which Account the alert is about (TXN-6). */
  institution: string
  identifier: { type: IdentifierType; value: string }
  /** The kind a proposed Account starts as, until its Member confirms it (TXN-8). */
  accountKind: AccountKind
  direction: 'debit' | 'credit'
  /** Whole minor units (TXN-29). */
  amountMinor: number
  currency: string
  /** The day, as `YYYY-MM-DD`. */
  date: string
  /** The other side, as the alert names it. */
  payee: string | null
  reference: string | null
}

/** An amount as an alert writes it, such as `1,250.50`, in whole minor units. */
export const minorUnits = (amount: string) => Math.round(Number(amount.replace(/,/g, '')) * 100)

/** A day written day first with a two-digit year, as Indian banks do: `05-12-26` is 2026-12-05. */
export const dayFirst = (date: string) => {
  const [day, month, year] = date.split(/[-/]/)
  return `20${year}-${month}-${day}`
}
