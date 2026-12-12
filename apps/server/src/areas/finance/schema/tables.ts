import type { Generated } from 'kysely'
import type { DocumentTables, ReviewTables } from '../../../core/core.ts'
import type { Declaration } from '../../../core/visibility/visibility.ts'
import type { FeedName } from '../prices/feeds.ts'
import type { AssetClass } from '../statements/cas.ts'

// TXN-2
export const accountKinds = ['savings', 'credit_card', 'deposit', 'loan', 'overdraft_loan', 'wallet', 'investment', 'retirement', 'cash', 'other_asset'] as const
export type AccountKind = (typeof accountKinds)[number]

// TXN-3: an account's or a card's last four digits, a UPI ID, or a tag number; a demat account's BO ID, a mutual fund folio's number (HLD-3).
export const identifierTypes = ['account', 'card', 'upi', 'tag', 'demat', 'folio'] as const
export type IdentifierType = (typeof identifierTypes)[number]

/** HLD-6: units bought or sold for money, moved with none stated, a dividend, or a Member's cost for units held before (HLD-17). */
export type InvestmentKind = 'buy' | 'sell' | 'in' | 'out' | 'dividend' | 'opening'

export interface FinanceTables {
  // shortcut: TXN-4's interest rate, tenure and EMI for a loan Account are not stored yet (an Overdraft loan's rate is, in
  // `account_limit`); add them when a family tracks a term loan.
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
  /** TXN-32, TXN-36, TXN-38: an Overdraft loan's limit on a day, with what its statement says beside it, or a Member's. */
  account_limit: {
    id: string
    account_id: string
    on_date: string
    limit_minor: number
    surplus_minor: number | null
    rate_bp: number | null
    interest_minor: number | null
    interest_saved_minor: number | null
    source: 'statement' | 'member'
    /** A Member's limit: the value it was entered with. */
    snapshot_id: string | null
  }
  /** TXN-25 to TXN-27: what Finance made of a Document, by its Capture; for a statement read, its Account and balances, and the gap its closing balance left (TXN-24). */
  statement: {
    id: string
    capture_id: string
    rule: string
    account_id: string | null
    from_date: string
    to_date: string
    opening_minor: number
    closing_minor: number
    /** Its closing balance less what the last statement's and the Transactions since make it; null until worked out (TXN-24). */
    gap_minor: number | null
  }
  /** TXN-25: its Person's say that this reader's statements of theirs go on this Account by themselves, though others see it. */
  statement_always: { id: string; account_id: string; person_id: string; reader: string }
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
    /** 1 while it waits on "Is this a Transfer?" and everyone who sees it sees its other sides (`waitingOnTransfer`). */
    transfer_waiting: Generated<number>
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
  /** HLD-1: a stock, an ETF, a mutual fund scheme or a bond, by its ISIN (or ticker and exchange). Not family data. */
  instrument: {
    id: string
    isin: string | null
    ticker: string | null
    exchange: string | null
    name: string
    asset_class: AssetClass
    currency: string
    /** The feed that prices it, once one has listed it (HLD-11). */
    feed: Generated<FeedName | null>
    /** The earliest day any Holding of it is dated, which its prices are fetched back to (HLD-33); and how far back they go. */
    wanted_from: Generated<string | null>
    priced_from: Generated<string | null>
    /** The feed whose public name it has; null while it has a statement's label (#56). */
    named_from: Generated<FeedName | null>
  }
  /** HLD-12: a held Instrument's price on a day, an exact decimal, from the feed that prices it. Not family data. */
  price: { id: string; instrument_id: string; on_date: string; price: string; source: FeedName }
  /** HLD-11, HLD-15: INR for one unit of `currency` on a day, an exact decimal, and the feed it came from. */
  fx_rate: { id: string; currency: string; on_date: string; rate: string; source: FeedName }
  /** HLD-13: a day a feed published a file (`open` 1), or a weekday it has none (0, a holiday). */
  price_day: { id: string; feed: FeedName; on_date: string; open: number }
  /** HLD-31: a feed's fetches: the newest day it covers, the day it was last tried and last failed, since when it fails and on how many days, the rows it skipped. */
  price_feed: { id: string; feed: FeedName; newest_day: string | null; tried_on: string | null; failed_on: string | null; failing_since: string | null; failed_days: Generated<number>; skipped: Generated<number> }
  /**
   * HLD-22: what an Account adds to net worth on a day, in the Home currency (a debt below zero), worked out from that day's
   * facts, prices and rates; and how many of its Holdings had no current price, were valued from a statement, or not at all.
   */
  account_value: { id: string; account_id: string; on_date: string; value_minor: number; stale: number; from_statement: number; unvalued: number }
  /** HLD-32: an Account whose stored values are worked out again from `from_date` on. Written by triggers (migration 0033). */
  value_due: { id: string; account_id: string; from_date: string }
  /**
   * HLD-6, HLD-7: one movement of units, or money, for one Instrument (none for a dividend INDmoney states only as a month's
   * total) in one Account; the amount as stated, in its currency (null: not stated); a note on anything worked out (HLD-17).
   */
  investment_transaction: {
    id: string
    account_id: string
    instrument_id: string | null
    on_date: string
    kind: InvestmentKind
    units: string
    amount_minor: number | null
    currency: string
    folio: string | null
    description: string
    note: string | null
    source: 'statement' | 'email' | 'member'
    holding_set_id: string | null
    capture_id: string | null
    reference: string | null
  }
  /** A company's name as a US buy email writes it, tied by a Member to its Instrument, for that Member's emails (HLD-7). */
  instrument_alias: { id: string; person_id: string; private: Generated<number>; instrument_id: string; name: string }
  /** A Member's (or the Cross-check's) word that the units of an Instrument worked out from emails were right on a day. */
  units_check: { id: string; account_id: string; instrument_id: string; on_date: string; units: string; source: 'member' | 'cross-check' }
  /**
   * HLD-24 to HLD-28: the INDmoney Cross-check's finding for one of INDmoney's codes, held for the Member whose INDmoney it
   * is. `target_id`: the Instrument (stocks and funds) or Account (EPF, NPS, PPF) it was matched to, or the Member chose
   * (`chosen`; null with `chosen` = not held in the Almirah). `capture_id`: the Capture of its waiting Review item.
   */
  cross_check: {
    id: string
    person_id: string
    code: string
    asset_type: string
    name: string
    status: 'agrees' | 'differs' | 'unmatched' | 'kept' | 'held' | 'not held' | 'gone'
    target_id: string | null
    chosen: Generated<number>
    their_units: string | null
    their_value_minor: number
    our_units: string | null
    our_value_minor: number | null
    checked_on: string
    capture_id: string | null
  }
  /**
   * HLD-4: one statement's Holdings in one Account on one day, with the value it states; the Balance snapshot it wrote, the
   * Document it came from, the depository's statement id and the file's hash (#56 review findings 3, 7, 9).
   */
  holding_set: { id: string; account_id: string; on_date: string; value_minor: number; snapshot_id: string | null; document_id: string | null; statement_key: string | null; content_hash: string; from_date: Generated<string | null> }
  /**
   * HLD-2: the units of one Instrument in a set, exactly as the statement prints them, and the statement's own label for it;
   * a folio's number; the value the statement states (HLD-30), and for a folio what it says was invested.
   */
  holding: { id: string; set_id: string; instrument_id: string; label: string; units: string; folio: string | null; value_minor: number | null; invested_minor: number | null }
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
  account_limit: { inherits: 'account', via: 'account_id', example: { on_date: '2026-01-02', limit_minor: 2_034_567, surplus_minor: 512_345, rate_bp: 850, source: 'member' } },
  // Seen as the Document's Capture is: its Owner's alone, Private, until a gap Review item links it to its Account (TXN-24).
  statement: { inherits: 'capture', via: 'capture_id', example: { rule: 'made-up.statement', from_date: '2026-01-01', to_date: '2026-01-31', opening_minor: 100_000, closing_minor: 90_000 } },
  // TXN-25: held for the Person who said it, while they see the Account; no one else ever learns of it.
  statement_always: { inherits: 'account', via: 'account_id', heldFor: 'person_id', example: { reader: 'made-up.statement' } },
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
  // HLD-1, spec Data: not family data, so one list every Member reads, and adds to from their own statements. No route lists
  // it: an Instrument is shown only through the Holdings a Viewer sees.
  instrument: { owner: null, everyMember: true, example: { isin: 'INE9MU990012', name: 'MADE-UP INDUSTRIES LIMITED', asset_class: 'equity', currency: 'INR' } },
  // Seen exactly as the Account it is in (spec, Data).
  // Worked out from Transactions (`FROM_TRANSACTIONS`), so a Member's word on its units has a Holding to be said of.
  holding_set: { inherits: 'account', via: 'account_id', example: { on_date: '2026-01-01', value_minor: 18_517_500, content_hash: 'from investment Transactions' } },
  holding: { inherits: 'holding_set', via: 'set_id', example: { label: 'MADE-UP INDUSTRIES LIMITED', units: '150.000', value_minor: 18_517_500 } },
  // HLD-11, spec Data: prices, rates and the feeds' days are public market data, not family data: every Member reads them.
  // Only the market job writes them. A price is shown only through the Holdings a Viewer sees.
  price: { owner: null, everyMember: true, example: { on_date: '2026-01-01', price: '1234.50', source: 'nse' } },
  fx_rate: { owner: null, everyMember: true, example: { currency: 'USD', on_date: '2026-01-01', rate: '88.1234', source: 'rbi' } },
  price_day: { owner: null, everyMember: true, example: { feed: 'nse', on_date: '2026-01-01', open: 1 } },
  price_feed: { owner: null, everyMember: true, example: { feed: 'nse', newest_day: '2026-01-01' } },
  // HLD-22, HLD-34: derived from the Account, so seen exactly as it is: a Private Account's values reach nobody else.
  account_value: { inherits: 'account', via: 'account_id', example: { on_date: '2026-01-01', value_minor: 987_654, stale: 0, from_statement: 0, unvalued: 0 } },
  value_due: { inherits: 'account', via: 'account_id', example: { from_date: '2026-01-01' } },
  // Seen exactly as its Account (spec, Data): a Private Account's Transactions, costs and returns reach nobody else.
  investment_transaction: { inherits: 'account', via: 'account_id', example: { on_date: '2026-01-01', kind: 'buy', units: '3.141593', amount_minor: 271_829, currency: 'USD', description: 'Made-up purchase', source: 'member' } },
  // A Member's own answer, for their own emails: no one else sees or uses it (review finding 2).
  instrument_alias: { owner: 'person_id', private: 'private', heldFor: 'person_id', goesWithOwner: true, example: { name: 'MADE-UP COMPANY INC' } },
  // Seen exactly as its Account.
  units_check: { inherits: 'account', via: 'account_id', example: { on_date: '2026-01-01', units: '3.141593', source: 'member' } },
  // Spec, Data: visible to that Member alone, no Guardian; it goes when they leave.
  cross_check: { owner: 'person_id', heldFor: 'person_id', goesWithOwner: true, example: { code: 'MADE-UP-1', asset_type: 'MF', name: 'Made-up Fund', status: 'agrees', their_units: '1.5', their_value_minor: 150_000, checked_on: '2026-01-01' } },
  // Due the day after the privacy suite's clock, so it shows as due wherever the Bill is seen.
  cycle: { inherits: 'bill', via: 'bill_id', example: { due_on: '2026-03-05', scheduled_on: '2026-03-05', expected_minor: 49_900, status: 'open' } },
}
