import { hdfcSavings } from './hdfc-savings.ts'
import { iciciCard } from './icici-card.ts'
import { hdfcCard } from './hdfc-card.ts'
import { iciciOverdraft } from './icici-overdraft.ts'
import { iciciSavings } from './icici-savings.ts'
import { idfcSavings } from './idfc-savings.ts'
import type { StatementRule } from './statement.ts'

/** Finance's statement parsers, one per bank and file format (TXN-26). */
export const statementRules: readonly StatementRule[] = [hdfcSavings, hdfcCard, iciciSavings, iciciCard, idfcSavings, iciciOverdraft]

/**
 * The banks' statement emails (TXN-25): the PDF is read as a Document, so the covering note is set aside with no model
 * asked. Each bank's statement sender, with its subject as received in 2026-12, the account ending and dates made up.
 */
export const statementMail = [
  { from: 'hdfcbanksmartstatement@hdfcbank.bank.in', subject: 'HDFC Bank Combined Email Statement for November-2026' },
  { from: 'emailstatements.cards@hdfcbank.bank.in', subject: 'Your HDFC Bank - Regalia Gold Credit Card Statement - November-2026' },
  { from: 'estatement@icici.bank.in', subject: 'ICICI Bank Statement from November 01, 2026 to November 30, 2026 for XXXXXXXX1234' },
  { from: 'credit_cards@icici.bank.in', subject: 'Amazon Pay ICICI Bank Credit Card Statement for the period November 6, 2026 to December 5, 2026' },
  { from: 'statement@idfcfirst.bank.in', subject: 'Your Account Statement for the month of November 2026' },
  // ICICI Bank's Money Saver (Overdraft loan) statement, from its older domain until about April 2026.
  { from: 'mortgageservice@icici.bank.in', subject: 'ICICI Bank Money Saver Account XXXXXXXX1234 Statement as on 02/11/2026' },
  { from: 'mortgageservice@icicibank.com', subject: 'ICICI Bank Money Saver Account XXXXXXXX1234 Statement as on 02/11/2026' },
] as const
