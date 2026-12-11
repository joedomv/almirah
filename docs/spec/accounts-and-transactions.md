# Spec: Accounts and Transactions

**Status:** approved by the owner on 2026-12-09. Decisions come from [ADR 0003](../adr/0003-finance-data-model.md), [ADR 0012](../adr/0012-onboarding.md), [ADR 0013](../adr/0013-parsing-alert-emails.md) and [ADR 0014](../adr/0014-categorising-and-detecting-bills.md).

## Purpose

Turn Captures into one trustworthy list of Transactions per Account, without counting anything twice, and without losing what a Member has corrected.

## Scope

- **In:** Accounts and their identifiers, proposed Accounts, routing Captures, merging, Transfers, refunds, Balance snapshots, bank and card statements, the spending total.
- **Out:** how a Capture is made (see *Sources and capture*), Payees, Categories and Bills (see *Categories, Payees and Bills*), investment Accounts' Holdings (see *Holdings and net worth*).

## Requirements

### Accounts

- **TXN-1** An Account has a name, a kind, an institution, one currency, an Owner, a Private flag, an "include in household totals" flag, and identifiers.
- **TXN-2** The kinds are: savings or current, credit card, deposit (FD, RD), loan, overdraft loan, wallet, investment, retirement (EPF, PPF, NPS), cash, other asset.
- **TXN-3** An identifier is an account's last four digits, a card's last four digits, a UPI ID or a tag number. A card identifier can name the Person who holds that card.
  (Amended, #56: an investment Account also has a demat account's BO ID (`demat`) or a mutual fund folio's number (`folio`), which a CAS routes its Holdings by (HLD-3).)
- **TXN-4** A loan Account can hold an interest rate, a tenure and an EMI amount. All three are optional.
- **TXN-5** A Member can add an Account by hand, for anything that sends no email.
- **TXN-39** An **other asset** Account holds something no Source or price feed covers, such as crypto, gold or property. A Member enters its value on a date, as a Balance snapshot, and adds a new value whenever they like. Each value holds until the next one. A value entered with a past date counts from that date (HLD-32).

### Overdraft loans

- **TXN-32** An Overdraft loan is a loan the borrower can pay into and draw from, such as a home loan with an overdraft. It has a limit, which the lender lowers over time, and it holds Transactions like a bank account. What is owed is the limit minus the surplus parked in it. What is owed can fall below zero, when more is parked than is owed, and the Account then counts as an asset.
- **TXN-33** The Account shows "available to withdraw": the surplus parked in it, which is the limit minus what is owed. This figure is never added to net worth, because it already lowers the debt.
- **TXN-34** Money paid in or drawn out pairs with the other Account's Transaction as a Transfer (TXN-18). It is never spending, income or a permanent repayment.
- **TXN-35** Each interest entry the lender charges is spending, under the built-in Category "Loan interest". It is the one kind of spending that happens inside a loan Account.
- **TXN-36** Each statement states the principal outstanding, the surplus held in the account, and the net of the two. The Almirah keeps them with the statement's date: the principal outstanding is the limit, and the net is what is owed. A Member can also set them by hand.
- **TXN-38** The statement also states the rate of interest, the interest for the month and the interest saved by the surplus. The rate is kept on the Account and feeds the interest Bill's estimate (CAT-29). The interest saved is shown on the Account.
- **TXN-37** An Overdraft loan that sends no alerts is updated from its monthly statement, and between statements its balance carries the statement's date. A Member can mark a Transaction in another Account as a Transfer to the loan ahead of the statement. The statement row then merges with it.

### Proposed Accounts

- **TXN-6** A Capture whose institution and identifier match no Account creates or joins a **proposed Account** for that pair.
- **TXN-7** A proposed Account, its identifiers, its Transactions and its waiting Captures are visible to the Member whose inbox they came from, and to nobody else: not their Guardian, not any other Member. To anyone else, a request about it is answered exactly as one about an id that does not exist, and its existence never changes what "As visible to you" says. The visibility layer enforces this: the Account is held for that Member (a declared property, `heldFor`), and everything that inherits from it follows. (Amended after review, 2026-12-10, #41.)
- **TXN-8** That Member confirms it by giving a name, an Owner and a Private setting, or attaches the identifier to an existing Account. Its waiting Captures are then merged. An alert from a Member's inbox is routed only to an Account owned by that Member or by the Almirah, and only when exactly one such Account matches its institution and identifier; two or more go to Review, and none proposes an Account. Another Member's Account is never a match, however visible it is. Once a Capture is linked to a confirmed Account, it is seen exactly as that Account is, whatever happens to the Account later; deleting a Private Capture (when its Member leaves) removes its link and keeps the Transaction. Attaching gives an Account with no institution the proposal's, and refuses one at a different institution. (Built as: each Capture makes its provisional Transaction on the proposed Account as it arrives, hidden with it; confirming shows them, and each Spender follows the new Owner, TXN-17, unless a Member set it. Amended after review, 2026-12-10, #41.) Attaching is to the Member's own Account or the Almirah's, as routing is, and merges as TXN-10 does, in the same transaction: a Transaction the Account already holds with the same reference takes the proposal's Captures, unless Member edits on the two disagree; one with no match moves in; anything else moves in and waits in Review as a suspected duplicate (TXN-12). (Amended after review, 2026-12-10, #43.)
- **TXN-9** A Capture that names no account at all goes to Review, where a Member picks the Account. So does one that shows only an account's last few digits, fewer than an identifier has (ICICI's `XX123`): it never proposes an Account, and the Member picks among the Accounts at its institution. Their choice remembers those digits on that Account, and later alerts with them go there by themselves while it is the only Account of that Member or the Almirah at that institution whose identifier ends with them. (#42, after review.)

### Merging Captures into Transactions

- **TXN-10** A transaction Capture joins an existing Transaction when all of these hold: same Account; same amount; same direction; dates within three days; and the same reference. A Transaction's reference is the one any of its Captures carries, compared without spaces, hyphens or case. Two different references never merge. When the evidence cannot tell one payment from two, because a reference is missing on one side or both, the Capture goes to Review (TXN-12) rather than merge. With no such Transaction at all, it creates a new Transaction. (Amended after review, 2026-12-10, #43.) A mandate's or standing instruction's id (an e-mandate's Mandate ID, a UMRN) names every payment made under it, so it is not a reference; so HDFC's card alert and e-mandate alert for one payment meet with no reference to settle them, and the second waits in Review, where the Member's answer merges them (#42).
- **TXN-11** Merging applies to Captures from the same Source as well as different ones, so two emails about one payment make one Transaction.
- **TXN-12** When more than one Transaction qualifies, or the only one does by amount, direction and date with no reference on one side to settle it, the Capture goes to Review as a suspected duplicate. As ADR 0003 says, the item is for the Account's Owner, or for any Full Member when the Almirah owns the Account; while it waits, its Capture is seen as that Account is. An item about a Capture on no Account yet (TXN-8, TXN-9) is for the Member whose inbox it came from. (Amended after review, 2026-12-10, #43. Built as: a later Capture that names a card's holder sets the Spender, unless a Member has set it.)
- **TXN-13** A Transaction made only from alerts is **provisional**. A statement row that merges into it makes it **confirmed**, and the statement's amount and date replace the alert's.
- **TXN-14** Fields a Member has set (Payee, Category, Spender, notes, Transfer link) are never changed by a later Capture.
- **TXN-15** Every Capture stays linked to its Transaction. A Member can undo a merge, which splits the chosen Capture into its own Transaction.

### Transaction fields

- **TXN-16** A Transaction has: Account, date, optional time, amount in minor units, currency, direction, Payee, Category, Spender, notes, status, and an optional original amount and currency.
- **TXN-17** The Spender is the holder of the card identifier when one is named. Otherwise it is the Account's Owner when that is a Person, and otherwise the Member whose inbox the Capture came from.

### Transfers and refunds

- **TXN-18** A debit in one of the Almirah's Accounts and a credit in another, for the same amount within three days, may be one Transfer. A Transfer is never counted as spending or income. Matching amount and date is not proof: the Almirah pairs them by itself only when both Accounts are one Person's, or one or both the Almirah's, and something corroborates it: one of the patterns of TXN-19, or one side's alert naming the other Account (one of its identifiers, or its Owner's own name as the other party). Any other match asks the Member in Review, "Is this a Transfer?", where they pick its other side or say it is none, for every candidate. When a second candidate arrives for a pair the rule made, that pair is undone and Review asks. A pair the rule made is worked out again when undoing or making a merge changes either side. Two Members' Accounts are never paired, by the rule or by a Member, so a Member who speaks for one side can always see what it is paired with (TXN-20). A Transfer is seen only by a Viewer who sees each side and the Account it goes into; to anyone else it is not there, and a side they see counts as spending or income for them, labelled "As visible to you". (Amended after review, 2026-12-10, #44.)
- **TXN-19** Three patterns are recognised from their counterparty: a credit card bill payment (the card's alert says a payment was received); a debit to a clearing corporation, which is a Transfer into that Person's investment Account; an EMI, which is a Transfer into the loan Account. A Transfer into an investment or loan Account is one-sided: it names its debit and the Account it went into, and has no credit Transaction until a real one arrives there (a statement row or a CAS line), which then joins it as its credit side. No Transaction is ever made from no alert: a loan's balance comes from its statements, and an investment Account's holdings from its CAS (ADR 0003). With several such Accounts of the Spender's, the Member picks one in Review. (Amended after review, 2026-12-10, #44.)
- **TXN-20** A Member can link two Transactions as a Transfer, or unlink them. (Built as, #44: a link by hand or a Review answer, a "no", and an unlink are all the Member's say on both sides, which the rule never changes, TXN-14. Unlinking never deletes a Transaction. Before anything is said about a side's own Transfer, a Member must be one who would see whatever it could be paired with: a Full Member who speaks for the Owner of each Account (that Person or their Guardian), and, for one of the Almirah's Accounts, one who sees every Account; otherwise the answer is a refusal in the same words, whether or not a Transfer they cannot see holds a side. The screens unlink, and answer Review; linking any two Transactions is in the API only so far.)
- **TXN-21** A movement whose other side is in no tracked Account is ordinary spending or income. (Built as, #44: so is a clearing-corporation or EMI debit while its Spender has no investment or loan Account; adding that Account later does not pair debits already made, which a Member links by hand.)
- **TXN-22** A credit from a Payee the Account has paid before is treated as a refund: it takes that Payee's Category and reduces that Category's spending. A Member can link it to the original purchase. (Built as, #44 and #50: the Payee is compared. A credit is a refund by itself only of the latest debit on the same Account to that name, within 90 days before it, for no more than that debit, and only when that debit is no Transfer; any other credit from a name the Account has paid asks the Member in Review which purchase it refunds, if any. A Member links or unlinks it with `refundOf`, only to a debit on the same Account. A refund reduces spending in its own period, counted against the Spender of the purchase it refunds, and follows that purchase when it is merged. Amended after review, 2026-12-10.)

### Balances

- **TXN-23** A Balance snapshot comes from an alert that states a balance, from a statement's closing balance, or from a Member.
- **TXN-24** When a new snapshot differs from the previous snapshot plus the Transactions between them, the Account is flagged "balance doesn't add up" in Notifications, with the gap.

### Statements

- **TXN-25** A bank or card statement arrives as a Document, by email or upload. Each row becomes a Capture, and the closing balance becomes a Balance snapshot.
- **TXN-26** Statement parsers are rules, one per bank and file format, each with a made-up fixture. No model reads statements in v1. A parser tells a withdrawal from a deposit by where the amount sits on the page, because the text alone does not say which column it was in.
- **TXN-27** A statement no parser can read is kept as a Document and raises a Review item saying so.
- **TXN-28** A statement row with no earlier alert creates a confirmed Transaction. This is how history from before the Almirah existed is loaded.

### Money and totals

- **TXN-29** Amounts are whole minor units with an ISO currency code. v1 is built and tested for INR and USD.
- **TXN-30** A total is shown in the Home currency. A foreign amount is converted at the rate for its own date. (Built as, #44: a rate is an exact decimal, applied without floating point, halves rounding away from zero, so a purchase and its full refund cancel. Until exchange rates arrive with #57, no rate is known, so the spending total lists each foreign currency's amount apart, as not converted, and never guesses it into the total.)
- **TXN-31** Spending for a period is debits minus refunds, excluding Transfers, over the Accounts the Viewer can see. A scope of Persons filters on Spender. (Built as, #44 and #50: grouped by Account, Spender, Category or Payee; a refund counts against its purchase's Category and Payee as they are now.)

## Data

| Table | Holds | Visibility |
|---|---|---|
| `account` | the fields in TXN-1 and TXN-4, proposed or confirmed (while proposed, its Owner is the Member it is proposed to, and it is Private) | has Owner and Private |
| `account_limit` | Overdraft loan Account, date, limit, surplus, rate, interest saved, where it came from | inherits from `account` |
| `account_identifier` | Account, type, value, holder Person | inherits from `account` |
| `transaction` | the fields in TXN-16 (`description` keeps the other side as the Capture wrote it; a Category says whether it is a model's suggestion), which fields a Member set, and the purchase a refund gives money back for | inherits from `account` |
| `transaction_capture` | Transaction, Capture | inherits from `account` |
| `transfer` | debit Transaction, the Account it went into, its credit Transaction there once one is seen (null until then, TXN-19), how it was linked (`rule` or `member`); each Transaction is in one Transfer at most | visible when its debit, its credit if any, and the Account it went into all are |
| `balance_snapshot` | Account, date, amount, where it came from | inherits from `account` |

## API

| Endpoint | Does |
|---|---|
| `GET /api/finance/accounts`, `POST`, `PATCH /:id` | List, add, edit Accounts |
| `GET /api/finance/net-worth` | What the Viewer's Accounts are worth, one total per currency until #57. `persons=` counts only those Persons' Accounts (APP-8). `hasAccounts`: whether the Viewer sees any Account at all, whatever `persons`, so Home says how to begin until one exists (APP-31) |
| `GET /api/finance/accounts/proposed`, `POST /:id/confirm` | Proposed Accounts: the Viewer's own. Confirm takes `{ name, ownerId, private }` (and optionally `kind`, `institution`, `inTotals`), or `{ accountId }` to attach the identifier to an Account they have |
| `GET /api/finance/transactions` | List, filtered by Account, period, Payee, Category, Spender, scope. (Built so far: `?accountId=`, required.) Each Transaction lists its Captures' ids, oldest first |
| `PATCH /api/finance/transactions/:id` | A Member's edits, each recorded as set by them (TXN-14). (Built so far: `spenderId`, `notes`, `refundOf`, `payeeId`, `categoryId`, and `always`, which makes the Category its Payee's rule, CAT-9.) |
| `POST /api/finance/transactions/:id/unmerge` | Undo a merge: `{ captureId }` leaves for a new Transaction made from its own fields |
| `GET /api/finance/review/:id`, `POST` | A Finance Review item of the Viewer's: the alert as read, the Accounts it may go to, and the Transactions a suspected duplicate may be. The decision is `{ accountId, transactionId? }`: left out, TXN-10 decides; `null`, a payment of its own. For `finance.transfer` (#44): the Transactions that may be its other side, with their Accounts, or the Accounts it may have gone into; the decision is `{ transactionId }` (`null`: no Transfer) or `{ accountId }`. For `finance.refund`: the purchases it may refund; the decision is `{ transactionId }` (`null`: no refund) |
| `POST /api/finance/transfers`, `DELETE /:id` | Link and unlink a Transfer: `{ debitId, creditId }` |
| `POST /api/finance/accounts/:id/snapshots` | Add a Balance snapshot by hand |
| `GET /api/finance/spending` | Totals by Category, Payee, Spender or Account. (Built so far: `?month=YYYY-MM`, this month in the Almirah's time zone when left out (OPS-6); `by=account` or `spender`; `persons=` Person ids joined by commas. Answers `{ month, from, to, currency, totalMinor, groups, unconverted, asVisibleToYou }`) |

## Screens

- **Finance → Accounts:** grouped by kind, with a lock on Private ones and each one's last alert date.
- **Account:** balance, Transactions, identifiers, Owner and Private, "Ask about this".
- **Transaction:** its fields, and "How we know": the Captures behind it, with undo merge.
- **Spending:** by Category for a period, with the Household and Person chips. (Built so far, #44: a month at a time, by Account or Spender.)
- **Notifications:** proposed Accounts, suspected duplicates, Captures with no account, balance gaps, unreadable statements.

## Acceptance

1. Two alerts for one payment (same Account, amount and day) produce one Transaction with two Captures.
2. An alert followed by its statement row produces one confirmed Transaction carrying the statement's amount and date.
3. A Member's Category survives a later statement row merging into that Transaction.
4. Undoing a merge yields two Transactions, each with its own Capture.
5. A card bill payment seen in the savings Account and on the card produces one Transfer, and spending is unchanged by it.
6. A debit to a clearing corporation is a Transfer and is absent from spending.
7. A refund reduces its Category's spending for the period.
8. A proposed Account from Member A's inbox, and its Captures, are absent from every response to Member B until A confirms it.
9. A Capture with no account number produces a Review item and no Transaction.
10. A snapshot that doesn't match the running balance raises the flag with the right gap.
11. A USD Transaction is converted at its own date's rate in an INR total.
12. Paying ₹5,00,000 into an Overdraft loan and drawing it out a month later leaves spending unchanged in both months. Net worth changes only by the interest charged.
13. An interest entry on an Overdraft loan appears in spending under "Loan interest".
14. "Available to withdraw" equals the limit on that date minus what was owed on that date.
15. A Transaction a Member marked as a Transfer to the loan merges with the statement row when the statement arrives, leaving one Transfer.
16. An other asset Account given a value of ₹10,00,000 dated three months ago adds that amount to net worth on every day since, until a later value replaces it.

## Open questions

1. **Statement samples.** Rules for the four banks' statements need a real statement from each, to learn the format and the password pattern.
2. **A model for statements.** TXN-26 keeps models away from statements in v1, because a statement is long and a wrong row is costly. Is that right, or should the hourly job try unknown formats?
3. **The three-day window** in TXN-10 and TXN-18 is a starting value, to be tuned on real data.
4. **The overdraft loan statement.** One real statement was read on 2026-12-08. Its layout is known: a summary row (sanction amount, principal outstanding, surplus, net balance, rate, principal and interest for the month, interest saved) and a table of value date, transaction date, remarks, withdrawal and deposit. Its password is the 12-digit account number. It is encrypted with AES-128, and pdf.js opened it. Still unseen: a row for a deposit or a withdrawal, since that month held only interest entries. No transaction alerts for the loan were found in the owner's inbox, so TXN-37 applies.
