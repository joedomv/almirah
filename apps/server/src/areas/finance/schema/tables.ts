import type { Generated } from 'kysely'
import type { DocumentTables, ReviewTables } from '../../../core/core.ts'
import type { Declaration } from '../../../core/visibility/visibility.ts'

// TXN-2
export const accountKinds = ['savings', 'credit_card', 'deposit', 'loan', 'overdraft_loan', 'wallet', 'investment', 'retirement', 'cash', 'other_asset'] as const
export type AccountKind = (typeof accountKinds)[number]

// TXN-3: an account's or a card's last four digits, a UPI ID, or a tag number.
export const identifierTypes = ['account', 'card', 'upi', 'tag'] as const
export type IdentifierType = (typeof identifierTypes)[number]

export interface FinanceTables {
  // shortcut: the loan fields (TXN-4) are not here yet; they arrive with the ticket that tracks loans.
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
    /** While it waits for its Member to confirm it: that Member, who alone sees it (TXN-6 to TXN-8). */
    proposed_for: string | null
  }
  balance_snapshot: { id: string; account_id: string; on_date: string; amount_minor: number; source: string }
  /** TXN-25 to TXN-27: what Finance made of a Document, by its Capture; for a statement read, its Account and balances, and the gap its closing balance left (TXN-24). */
  statement: {
    id: string
    capture_id: string
    outcome: 'read' | 'unreadable' | 'not-a-statement' | 'held' | 'left'
    rule: string | null
    /** Why it could not be read, in words for its Member (TXN-27). */
    reason: string | null
    account_id: string | null
    from_date: string | null
    to_date: string | null
    opening_minor: number | null
    closing_minor: number | null
    /** Its closing balance less what the last statement's and the Transactions since make it; null until worked out (TXN-24). */
    gap_minor: number | null
    /** A Private statement held for its Owner (TXN-25): what its rule read, as JSON, until they place it or leave it. */
    held: string | null
  }
  account_identifier: { id: string; account_id: string; type: IdentifierType; value: string; holder_id: string | null }
  transaction: {
    id: string
    account_id: string
    on_date: string
    at_time: string | null
    amount_minor: number
    currency: string
    direction: 'debit' | 'credit'
    /** The other side, as the Capture wrote it. */
    description: string | null
    spender_id: string | null
    notes: string | null
    status: 'provisional' | 'confirmed'
    original_amount_minor: number | null
    original_currency: string | null
    /** The reference its first Capture carried, such as a UPI reference: two Captures with different ones never merge (TXN-10). */
    reference: string | null
    /** The columns a Member has set, as a JSON list: a later Capture never changes them (TXN-14). */
    member_set: Generated<string>
    /** For a refund: the purchase on the same Account it gives money back for (TXN-22). */
    refund_of: string | null
    /** The cleaned-up counterparty (CAT-1); its raw name stays in `description` and on the Capture. */
    payee_id: string | null
    /** The alias it was named by: an alias is seen only through the Transactions that carry its raw name. */
    alias_id: string | null
    /** At most one (CAT-6); none on a Transfer. */
    category_id: string | null
    /** 1 while the Category is a model's suggestion (CAT-8). */
    category_suggested: Generated<number>
  }
  transaction_capture: { id: string; transaction_id: string; capture_id: string }
  /** The Account a suspected duplicate is about, while its Review item waits (TXN-12). */
  capture_account: { id: string; capture_id: string; account_id: string }
  /**
   * Money moved between the Almirah's own Accounts: never spending or income (TXN-18). A debit, and the Account it went
   * into; its credit there once one is seen, null until then (TXN-19). `rule` linked them, or a `member` did (TXN-20).
   */
  transfer: { id: string; debit_id: string; credit_id: string | null; to_account_id: string; linked_by: 'rule' | 'member' }
  /** The Almirah's two-level list (CAT-5): a group has no parent. `builtin` is a shipped Category's key (`builtin-categories.ts`). */
  category: { id: string; name: string; parent_id: string | null; kind: 'expense' | 'income'; builtin: string | null }
  /**
   * CAT-1, CAT-3: `category_id` is the rule a Member set (CAT-7, CAT-9); `suggested_id` the model's Category for it (CAT-8).
   * `held_for` is the Member whose Transaction made it. Kept apart by side: see `owner_id`.
   */
  payee: {
    id: string
    name: string
    kind: 'person' | 'business' | 'unknown'
    category_id: string | null
    suggested_id: string | null
    named_by: 'code' | 'model' | 'member'
    held_for: string | null
    /** The side it is on: null and 0 for the Almirah's shared Payees; a Person and 1 for their Private Accounts'. */
    owner_id: string | null
    private: number
  }
  /** CAT-2: a raw name, upper-cased with spaces collapsed, and its Payee. `waiting`: for the Categorise job's model, `any` or a `local` one only. */
  payee_alias: { id: string; raw: string; payee_id: string; decided_by: 'code' | 'model' | 'member'; waiting: 'any' | 'local' | null }
  /** CAT-16: an expected recurring payment, about one Account: the one it is paid from, or the card or loan it pays (CAT-20, CAT-29). */
  bill: {
    id: string
    account_id: string
    kind: BillKind
    name: string
    payee_id: string | null
    instruction: string | null
    every: Every
    every_days: number | null
    expected_minor: number
    fixed: number
    status: BillStatus
    /** The due date a suggestion carries (CAT-17), used for its first Cycle when it is confirmed. */
    first_due: string | null
    /** An Overdraft loan's yearly interest rate, in basis points (CAT-29). */
    rate_bp: number | null
  }
  /** CAT-22: one occurrence of a Bill. Upcoming, due and overdue are worked out from `due_on` and today (CAT-25). */
  cycle: {
    id: string
    bill_id: string
    due_on: string
    /** The day its Bill's schedule gives it, counted from the Bill's first due date; `due_on` differs once a notice moves it (CAT-23). */
    scheduled_on: string
    expected_minor: number
    status: 'open' | 'paid' | 'skipped'
    transaction_id: string | null
    /** A Member's choice is never changed by code (CAT-26). */
    set_by: Generated<'code' | 'member'>
  }
}

// CAT-16, CAT-20, CAT-29: a Payee's Bill; a credit card's or a loan's own; an Overdraft loan's monthly interest.
export type BillKind = 'payee' | 'card' | 'loan' | 'interest'
// CAT-16: monthly, quarterly, yearly, or every so many days.
export const everies = ['month', 'quarter', 'year', 'days'] as const
export type Every = (typeof everies)[number]
// CAT-19: a suggestion until a Member confirms or dismisses it; a confirmed Bill may be paused (CAT-21).
export type BillStatus = 'suggested' | 'confirmed' | 'paused' | 'dismissed'

// Finance's tables, the People it names, and the Captures and Review items it reads and raises.
export type Tables = FinanceTables & ReviewTables & Pick<DocumentTables, 'document'> & { person: { id: string; name: string } }

/** How Finance's tables are seen (ADR 0003): visibility lives on the Account, and everything else inherits it. */
export const tables: Record<keyof FinanceTables, Declaration> = {
  account: {
    owner: 'owner_id',
    private: 'private',
    // TXN-7: a proposed Account, and all that inherits from it, is seen by the Member it is proposed to alone.
    heldFor: 'proposed_for',
    example: { name: 'Made-up savings', kind: 'savings', institution: 'Example Bank', currency: 'INR', in_totals: 1 },
  },
  balance_snapshot: {
    inherits: 'account',
    via: 'account_id',
    example: { on_date: '2026-01-01', amount_minor: 987_654, source: 'member' },
  },
  account_identifier: { inherits: 'account', via: 'account_id', example: { type: 'account', value: '4321' } },
  // Seen as the Document's Capture is: its Owner's alone, Private, until a gap Review item links it to its Account (TXN-24).
  statement: { inherits: 'capture', via: 'capture_id', example: { outcome: 'not-a-statement' } },
  // A Payee, and an alias, is seen through the Transactions the Viewer sees that it names (spec, Data). A Private Account's
  // Transactions use their Owner's Private Payees, so nothing of them reaches the shared side (open question 3).
  transaction: {
    inherits: 'account',
    via: 'account_id',
    governs: [
      { table: 'payee', via: 'payee_id' },
      { table: 'payee_alias', via: 'alias_id' },
    ],
    example: { on_date: '2026-01-02', amount_minor: 12_345, currency: 'INR', direction: 'debit', description: 'MADE-UP STORE', status: 'provisional' },
  },
  // A Capture behind a Transaction is seen exactly as its Account is (TXN-8). The privacy suite links its example to the example Capture.
  transaction_capture: { inherits: 'transaction', via: 'transaction_id', governs: { table: 'capture', via: 'capture_id' }, example: {} },
  // A suspected duplicate's Capture is seen as the Account it may belong to, so its Review item reaches who reviews that Account (ADR 0003).
  capture_account: { inherits: 'account', via: 'account_id', governs: { table: 'capture', via: 'capture_id' }, example: {} },
  // Seen only by a Viewer who sees its debit, its credit and the Account it went into, so it never tells anyone of a side or
  // an Account they cannot see (TXN-18).
  transfer: {
    inherits: 'transaction',
    via: 'debit_id',
    also: [
      { inherits: 'transaction', via: 'credit_id' },
      { inherits: 'account', via: 'to_account_id' },
    ],
    example: { linked_by: 'rule' },
  },
  // The Almirah's list (CAT-5): every Member reads it and picks from it; only a Full Member changes it (the routes say so).
  category: { owner: null, everyMember: true, example: { name: 'Made-up category', kind: 'expense' } },
  // Seen through the Transactions that name it (above). Until one does: as its Owner and Private say, and only by the Member
  // whose Transaction made it while that is held.
  payee: { owner: 'owner_id', private: 'private', heldFor: 'held_for', example: { name: 'Made-up payee', kind: 'business', named_by: 'code' } },
  payee_alias: { inherits: 'payee', via: 'payee_id', example: { raw: 'MADE-UP PAYEE 42', decided_by: 'code' } },
  // A Bill, its suggestion and its Cycles are seen exactly as the Account they are about (ADR 0003): a Private Account's
  // Bills reach nobody who cannot see it, nor does any count of them.
  bill: { inherits: 'account', via: 'account_id', example: { kind: 'payee', name: 'Made-up bill', every: 'month', expected_minor: 49_900, fixed: 1, status: 'confirmed' } },
  // Due the day after the privacy suite's clock, so it shows as due wherever the Bill is seen.
  cycle: { inherits: 'bill', via: 'bill_id', example: { due_on: '2026-03-05', scheduled_on: '2026-03-05', expected_minor: 49_900, status: 'open' } },
}
