import { hdfcSavings } from './hdfc-savings.ts'
import { iciciSavings } from './icici-savings.ts'
import type { StatementRule } from './statement.ts'

/** Finance's statement parsers, one per bank and file format (TXN-26). */
export const statementRules: readonly StatementRule[] = [hdfcSavings, iciciSavings]
