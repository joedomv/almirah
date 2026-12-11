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

- **TXN-10** A transaction Capture joins an existing Transaction when all of these hold: same Account; same amount; same direction; dates within three days; and the same reference. A Transaction's reference is the one any of its Captures carries, compared without spaces, hyphens or case. Two different references never merge. When the evidence cannot tell one payment from two, because a reference is missing on one side or both, the Capture goes to Review (TXN-12) rather than merge. With no such Transaction at all, it creates a new Transaction. (Amended after review, 2026-12-10, #43.) A mandate's or standing instruction's id (an e-mandate's Mandate ID, a UMRN) names every payment made under it, so it is not a reference; so HDFC's card alert and e-mandate alert for one payment meet with no reference to settle them, and the second waits in Review, where the Member's answer merges them (#42). A statement row (#48, after review) is matched first by reference: the one Transaction on the same Account, in the same direction, with the same reference, within three days, is that row whatever the two amounts, and the statement's amount wins; two or more go to Review. A row with no reference to settle it joins a provisional Transaction by itself only when they agree on amount and direction, are at most one day apart, and nothing else in the three-day window could be either of them: no other Transaction the row, and no other row of the same statement the Transaction. Anything looser goes to Review (TXN-12).
- **TXN-11** Merging applies to Captures from the same Source as well as different ones, so two emails about one payment make one Transaction.
- **TXN-12** When more than one Transaction qualifies, or the only one does by amount, direction and date with no reference on one side to settle it, the Capture goes to Review as a suspected duplicate. (A statement row is the one exception, and a narrow one: TXN-10.) As ADR 0003 says, the item is for the Account's Owner, or for any Full Member when the Almirah owns the Account; while it waits, its Capture is seen as that Account is. An item about a Capture on no Account yet (TXN-8, TXN-9) is for the Member whose inbox it came from. (Amended after review, 2026-12-10, #43. Built as: a later Capture that names a card's holder sets the Spender, unless a Member has set it.)
- **TXN-13** A Transaction made only from alerts is **provisional**. A statement row that merges into it makes it **confirmed**, and the statement's amount and date replace the alert's. (Built as, #48, after review: a statement row is matched in its own way, TXN-10. It confirms what it joins, and its amount and date replace the alert's; deciding a row's Review item confirms what the row joins or makes. A Transaction a row joined or made is no candidate for the statement's later rows, so two equal payments in one statement are two Transactions. Undoing a merge keeps a Transaction confirmed while a statement row is behind it. A row that moves a Transaction's day or amount takes away what code linked on the old evidence: a Transfer the rule paired, a refund code linked, and the Cycles they paid are worked out again; a link a Member made stays (review finding 7).)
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

- **TXN-23** A Balance snapshot comes from an alert that states a balance, from a statement's closing balance, or from a Member. (Built as, #48: the alerts that state one are IDFC FIRST Bank's account credit ("New balance") and ICICI's FASTag toll ("Available balance"); the snapshot is on the alert's day.)
- **TXN-24** When a new snapshot differs from the previous snapshot plus the Transactions between them, the Account is flagged "balance doesn't add up" in Notifications, with the gap. (Built as, #48: a statement's closing balance is checked against the last statement's closing balance before it, or, for an Account's first statement, its own opening balance the day before its period, plus every Transaction on the Account after that day up to its last day. Balances from alerts and Members are kept but neither checked nor checked against: an alert's is taken partway through a day, and a Member's at an hour no one records. The check waits while a row of the statement is not yet placed on a Transaction (a suspected duplicate in Review); it runs when the last such item is decided, and the statement job catches up any check still waiting every five minutes, so a dismissed row also leads to it (review finding 8). Statements may arrive in any order: when one is checked, the next later statement on the Account is checked again against it, and its gap is raised, changed or cleared. When no statement covers the days between the one a check is based on and this one, the item says so: the gap may lie there (review finding 9). A gap is a Review item, `finance.balance-gap`, for whoever reviews the Account, naming it, the statement's last day, its closing balance, what the Transactions make it and the gap; it is only dismissed.)

### Statements

- **TXN-25** A bank or card statement arrives as a Document, by email or upload. Each row becomes a Capture, and the closing balance becomes a Balance snapshot. (Built as, #48: every five minutes, each Member's own new Documents are read as them, a few at a time, in the PDF child process with its limits. A statement is placed on the one Account of the Member's own or the Almirah's that its institution and last four digits name, as an alert is (TXN-8); none proposes one; two or more make it unreadable (TXN-27). It is placed by itself only when everyone who sees that Account also sees the Document. Otherwise nothing of it is written, and one Review item, `finance.statement-shared`, held for the Document's Owner alone, says the statement is Private and the Account is seen by others, and offers to place it there anyway or leave it unread; a statement attached to mail is Private, so for a shared Account this is the usual case. Only Accounts the Owner sees are ever matched, so the item never tells of another's Account (review finding 1). Each row keeps its identity: its day, direction, amount and words, and which of the statement's identical rows it is. A row of an overlapping statement (a mid-month download, then the month) with an identity already loaded on the Account is that Transaction, and joins it; and in Review a row is never offered the Transaction another row of its own statement is (review finding 5). A proposed Account attached to another takes its statements and their balances with it, and a Transaction that absorbs a statement row is confirmed with the row's amount and day (review finding 6). Each row is a Capture of the Document's Owner, Private, pointing to the Document, of kind `finance.statement.<bank>.<format>`; the closing balance is a snapshot on the period's last day. A Document that is no statement is left for other Areas. The banks' statement emails are known by their sender and masked subject: their covering note is set aside by rule, with no model asked, CAP-21. HDFC Bank's card statement prints its total due rounded to the rupee and carries the exact balance forward, so its closing balance is the sum of its summary's parts.)
- **TXN-26** Statement parsers are rules, one per bank and file format, each with a made-up fixture. No model reads statements in v1. A parser tells a withdrawal from a deposit by where the amount sits on the page, because the text alone does not say which column it was in. (Built as, #48: five rules, from real statements read 2026-12-11: HDFC Bank's combined statement (savings pages), ICICI Bank's and IDFC FIRST Bank's savings statements, and HDFC Bank's and ICICI Bank's credit card statements. The savings rules take each amount's column from the header nearest it, page by page. The card statements print one amount column: HDFC marks a credit with a + before the amount, ICICI with CR after it. A rule reads one account or card per statement and refuses one naming more. A statement whose rows do not take its opening balance to its closing one is not loaded. Kotak has no rule yet: no statement was supplied.)
- **TXN-27** A statement no parser can read is kept as a Document and raises a Review item saying so. (Built as, #48: a Document no rule recognises counts as a statement when its words say it is one of a savings or current account or a credit card, and not a CAS. The item, `finance.statement-unreadable`, is for the Document's Owner, says why (no rule for its format; its rows or balances could not be read; its rows do not add up; two Accounts match it), and is only dismissed. Nothing of such a statement is loaded.)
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
| `balance_snapshot` | Account, date, amount, where it came from (`alert`, `statement`, `member`) | inherits from `account` |
| `statement` | the Document's Capture, what it was (`read`, `unreadable`, `not-a-statement`; `held` for its Owner, with what was read, and `left` when they leave it unread), the rule, why it could not be read, its Account, period, opening and closing balances, and its gap (TXN-24; null until worked out) | inherits from the Document's `capture` |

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

1. **Statement samples.** Rules for the four banks' statements need a real statement from each, to learn the format and the password pattern. (2026-12-11, #48: HDFC, ICICI and IDFC savings and HDFC and ICICI card statements were supplied and have rules. Still wanted: a Kotak statement; a combined statement with two savings accounts; a card statement with an add-on card; and a second month of each, to see a statement follow on from the last.) Passwords: HDFC's combined statement, the Customer ID; HDFC's card, not said in its email; ICICI's, the first four letters of the name in lower case then the birthday's DDMM; IDFC's, the birthday as DDMMYYYY.
2. **A model for statements.** TXN-26 keeps models away from statements in v1, because a statement is long and a wrong row is costly. Is that right, or should the hourly job try unknown formats?
3. **The three-day window** in TXN-10 and TXN-18 is a starting value, to be tuned on real data.
4. **The overdraft loan statement.** One real statement was read on 2026-12-08. Its layout is known: a summary row (sanction amount, principal outstanding, surplus, net balance, rate, principal and interest for the month, interest saved) and a table of value date, transaction date, remarks, withdrawal and deposit. Its password is the 12-digit account number. It is encrypted with AES-128, and pdf.js opened it. Still unseen: a row for a deposit or a withdrawal, since that month held only interest entries. No transaction alerts for the loan were found in the owner's inbox, so TXN-37 applies.
