import { hdfcSavings } from './hdfc-savings.ts'
import { iciciCard } from './icici-card.ts'
import { hdfcCard } from './hdfc-card.ts'
import { iciciSavings } from './icici-savings.ts'
import { idfcSavings } from './idfc-savings.ts'
import type { StatementRule } from './statement.ts'

/** Finance's statement parsers, one per bank and file format (TXN-26). */
export const statementRules: readonly StatementRule[] = [hdfcSavings, hdfcCard, iciciSavings, iciciCard, idfcSavings]
