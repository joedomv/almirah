import type { Placed, Word } from '../../../core/core.ts'
import type { Identifier } from '../parsers/alert.ts'
import type { AccountKind } from '../schema/tables.ts'
import { textOf } from './layout.ts'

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

/**
 * Whether a Document no rule recognised still reads like a bank or card statement, so that it is said to be unreadable
 * (TXN-27) rather than passed over as some other kind of Document.
 * shortcut: words only; once Areas read other Documents (CAS, #56), ask each Area whether it claims one instead.
 */
export const looksLikeStatement = (text: string) => /\bstatement\b/i.test(text) && /\b(savings account|current account|credit card|account statement|statement of account)\b/i.test(text) && !/consolidated account statement/i.test(text)

/** A statement's rows take it from its opening balance to its closing one. Debts grow with debits; everything else with credits. */
export function addsUp(statement: Statement) {
  const sign = isDebt(statement.accountKind) ? -1 : 1
  const net = statement.rows.reduce((sum, row) => sum + (row.direction === 'credit' ? sign : -sign) * row.amountMinor, 0)
  return statement.openingMinor + net === statement.closingMinor
}

/** Account kinds whose balance is what is owed (net worth counts them below zero). */
export const isDebt = (kind: AccountKind) => kind === 'credit_card' || kind === 'loan' || kind === 'overdraft_loan'
