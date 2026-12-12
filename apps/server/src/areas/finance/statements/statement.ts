import type { Placed } from '../../../core/core.ts'
import type { Identifier } from '../parsers/alert.ts'
import type { AccountKind } from '../schema/tables.ts'
import { textOf, type Word } from './layout.ts'

/** A row of a statement as a rule reads it: what becomes one Capture (TXN-25). */
export interface StatementRow {
  date: string
  direction: 'debit' | 'credit'
  amountMinor: number
  description: string | null
  reference: string | null
}

/**
 * What a rule reads from a bank or card statement (TXN-25): the Account it is about, its period, its opening and closing
 * balances, and its rows. A balance is what the Account holds; for a credit card, what is owed (a credit balance is below zero).
 */
export interface Statement {
  institution: string
  identifier: Identifier
  accountKind: AccountKind
  currency: string
  from: string
  to: string
  openingMinor: number
  closingMinor: number
  rows: StatementRow[]
  /** A credit card's total due as printed, which its Bill's Cycle expects (CAT-20). */
  dueMinor?: number
  /** An Overdraft loan's summary (TXN-36, TXN-38); its closing balance is what is owed, the limit less the surplus. */
  overdraft?: OverdraftSummary
}

/** What an Overdraft loan statement's summary states, as on its last day (TXN-36, TXN-38). */
export interface OverdraftSummary {
  /** The principal outstanding: the limit, which the lender lowers over time. */
  limitMinor: number
  /** The surplus parked in the account: what is available to withdraw. */
  surplusMinor: number
  /** The yearly rate of interest, in basis points. */
  rateBp: number
  /** The interest for the month, and the interest the surplus saved. */
  interestMinor: number
  interestSavedMinor: number
}

/**
 * A statement parser (TXN-26): one rule per bank and file format, recognised by words only that format prints, reading the
 * pages by where each word sits. No model reads a statement in v1.
 */
export interface StatementRule {
  /** Stored as `rule:<id>` on each row's Capture (CAP-17). */
  id: string
  /** The kind of each row's Capture, such as `finance.statement.hdfc.savings`. */
  kind: string
  /** Each must match the statement's text, a line to a row of text, for the rule to be tried. */
  recognise: readonly RegExp[]
  /** The statement, or why it cannot be read. */
  read(pages: Word[][]): Statement | string
  /** Made-up statements laid out as the bank lays its real one out, with what each must read as (TXN-26). */
  fixtures: readonly { name: string; pages: Placed[][]; read: Statement }[]
}

/** The rule whose format a statement is in, if any. */
export const ruleFor = (rules: readonly StatementRule[], pages: Word[][]) => {
  const text = textOf(pages)
  return rules.find((rule) => rule.recognise.every((pattern) => pattern.test(text)))
}

/** A statement's rows take it from its opening balance to its closing one. Debts grow with debits; everything else with credits. */
export function addsUp(statement: Statement) {
  const sign = isDebt(statement.accountKind) ? -1 : 1
  const net = statement.rows.reduce((sum, row) => sum + (row.direction === 'credit' ? sign : -sign) * row.amountMinor, 0)
  return statement.openingMinor + net === statement.closingMinor
}

/** Account kinds whose balance is what is owed (net worth counts them below zero). */
export const isDebt = (kind: AccountKind) => kind === 'credit_card' || kind === 'loan' || kind === 'overdraft_loan'

/**
 * TXN-25: an account or card number in a statement's words is never kept whole. Any run of nine or more digits keeps its
 * last four and the rest become X, as banks mask them; the last four are what matching uses.
 */
export const masked = (text: string) => text.replace(/\d{9,}/g, (run) => 'X'.repeat(run.length - 4) + run.slice(-4))
