import type { Declaration } from '../../../core/visibility/visibility.ts'

// TXN-2
export const accountKinds = ['savings', 'credit_card', 'deposit', 'loan', 'overdraft_loan', 'wallet', 'investment', 'retirement', 'cash', 'other_asset'] as const
export type AccountKind = (typeof accountKinds)[number]

export interface FinanceTables {
  // shortcut: identifiers (TXN-3) and the loan fields (TXN-4) are not here yet; they arrive with the tickets that route Captures and track loans.
  account: {
    id: string
    name: string
    kind: AccountKind
    institution: string | null
    currency: string
    /** A Person's id, or null when the Almirah owns it. */
    owner_id: string | null
    private: number
    in_totals: number
  }
  balance_snapshot: { id: string; account_id: string; on_date: string; amount_minor: number; source: string }
}

/** How Finance's tables are seen (ADR 0003): visibility lives on the Account, and everything else inherits it. */
export const tables: Record<keyof FinanceTables, Declaration> = {
  account: {
    owner: 'owner_id',
    private: 'private',
    example: { name: 'Made-up savings', kind: 'savings', institution: 'Example Bank', currency: 'INR', in_totals: 1 },
  },
  balance_snapshot: {
    inherits: 'account',
    via: 'account_id',
    example: { on_date: '2026-01-01', amount_minor: 987_654, source: 'member' },
  },
}
