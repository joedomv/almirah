---
status: accepted
---

# Finance v1 data model: Captures merge into Transactions, and privacy lives on Accounts

Finance data arrives from several overlapping Sources: alert emails, statements, CAS. It must respect Owner and Private for a family. So the v1 model separates raw captures from canonical records, and puts visibility on the Account. Terms are defined in `GLOSSARY.md`.

## Decision

- **Captures → Transactions.** Every raw item from a Source is kept as a Capture. Captures with the same Account and amount, dates within ±3 days, and matching reference numbers (when both have one) merge into one Transaction.
  - Alerts are provisional. The statement confirms them and wins on amount and date.
  - Member edits (category, Spender, notes, Transfer links) are never overwritten by a Source.
  - Unmatched, low-confidence or suspected-duplicate Captures go to Review: the Account's Owner reviews, or any Full Member for Almirah-owned Accounts.
- **Accounts:**
  - **Visibility lives on the Account only.** Owner (a Person or the Almirah) and Private are set on the Account, and Transactions inherit them. There is no per-Transaction privacy: it would leak through balances and statements anyway.
  - **A statement follows its Account too** (added 2026-12-11, #56 review). What a statement gives (Holdings, Balance snapshots, identifiers) is placed on an existing Account automatically only when everyone who sees the Account also sees the statement's Document. Otherwise nothing is written, and the Document's Owner is asked whether to place it there anyway; their decision is recorded. A new Account made from a Private Document is Private to its Owner. Making a Document Private later does not hide what it already put on an Account others see. The Owner may say "always" for one Account and one kind of statement (#48): their own later statements of that kind for it are then placed without asking, until they turn it off on the Account; it never covers another Member's Documents. The same question is asked, before anything moves, when a proposed Account made from a Private statement is confirmed as anything but Private to its Owner, or attached to an Account others see (#49 review).
  - **Spender is separate from Owner**, so add-on cards and joint accounts still answer "who spent what".
  - **Routing:** Accounts carry identifiers (account last-4, card last-4s, UPI IDs) that route Captures to them.
  - **Balances:** Balance snapshots give the value of balance-only Accounts (EPF, PPF, FD, NPS, plain loans) and are used to check running balances. An "other asset" Account (crypto, gold, property) is valued only by Balance snapshots a Member enters.
  - **Overdraft loans** (added 2026-12-08) are loans the borrower can pay into and draw from. They hold Transactions and have a limit that steps down. Money moved in or out is a Transfer, never a repayment or spending. Each interest entry is spending. What is owed counts as debt in net worth; "available to withdraw" (limit minus owed) is shown but never added. The monthly interest is a Bill whose expected amount is an estimate that moves with what is owed.
- **Net worth is per viewer.** Each Member's totals use only the Accounts they can see, so another Member's Private Account never leaks through a household total. Almirah-owned Accounts count once. Dependents' Accounts count by default.
- **Spending:**
  - **Transfers** pair two Transactions between the Almirah's own Accounts and are never spending. An SIP is a Transfer into an investment Account, and an EMI is a Bill paid by a Transfer into a loan Account.
  - **Categories:** one per Transaction, from an editable two-level list. No splits in v1. Refunds are credits in the same Category.
  - **Payees** carry the category rules.
- **Bills and holdings:**
  - **Bills** have Cycles (upcoming, due, paid, overdue, skipped). Bills are suggested from repeated Transactions and confirmed by a Member.
  - **Holdings** are units of an Instrument on a date. Monthly CAS snapshots are kept as history, and the detailed CAS gives investment Transactions for cost basis and XIRR. All of a Person's mutual funds form one investment Account, with the folio kept on the Holding.
    (Amended 2026-12-11, #58, by the owner's decision: no detailed CAS is received. Investment Transactions come from the monthly CDSL eCAS's own transactions, INDmoney's US stock emails and Members, in one shape a detailed-CAS reader can also fill. A US stocks Account's Holdings are worked out from its Investment Transactions, as no statement gives them. Units no Investment Transaction explains have no known cost, and no return is shown for a Holding that has any until a Member gives their cost.)
- **Money:** INR and USD from v1, with any ISO currency allowed by the model. Amounts are stored in minor units with a currency code. Each Account has one currency, and a Transaction may keep its original amount and currency. Totals are shown in the Almirah's Home currency, at each day's rate.
- **History follows the facts** (added 2026-12-08). A past day's value is built from what was held that day and that day's prices. When something dated in the past is added or corrected, such as a Holding added later with an earlier date, the days from that date forward are worked out again.

- **Groundwork for later planning (ADR 0006):** loan Accounts have optional interest rate, tenure and EMI fields; the built-in Categories include income (salary, interest, dividends); every Holding carries an asset class.

## Out of scope for v1

Split transactions, the principal/interest split on EMIs, and tax (capital gains, Schedule FA, LRS).
