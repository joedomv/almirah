# Spec: Categories, Payees and Bills

**Status:** approved by the owner on 2026-12-09. Decisions come from [ADR 0014](../adr/0014-categorising-and-detecting-bills.md), [ADR 0003](../adr/0003-finance-data-model.md) and [ADR 0010](../adr/0010-packaging-and-remote-access.md).

## Purpose

Say what each Transaction was for, and keep track of what the family has to pay and when, while asking a Member only for what the Almirah cannot work out.

## Scope

- **In:** Payees and their aliases, Categories, suggestions, the question about payments to people, Bills, Cycles, matching payments, reminders.
- **Out:** making Transactions (see *Accounts and Transactions*), the hourly job's machinery (see *Sources and capture*).

## Requirements

### Payees

- **CAT-1** A Payee is the cleaned-up counterparty of a Transaction. The raw text is kept on the Capture.
- **CAT-2** A raw name is resolved in this order: the alias table; code that strips noise (city codes, trailing digits, "PVT LTD", gateway prefixes); the hourly job's model, for a raw name seen for the first time. A model's answer is added to the alias table. (Built as, #50: code also drops references and phone numbers anywhere in a name, names a raw name the built-in merchant list knows, and joins a cleaned name to an existing Payee of that name on the same side (see Data). The model step is its own hourly job, Categorise (ASK-20), asked only about a Payee code named that has no rule and is not a person. It is sent the raw name, masked and with no numbers, and the Category list, nothing about the Transaction, the Account or the Member. A name that could be a person's (plain words with no business evidence in them, on any channel) or that holds a code goes only to a local model, and otherwise stays Uncategorised with no call. A reply may name an established Payee on the same side exactly: the raw name and its payments go there and take that Payee's Category, and the reply's Category is not written on it. Otherwise it may rename the Payee code made for that raw name alone and suggest a Category on the list. Each raw name is claimed before its call and the reply is checked again when written.)
- **CAT-3** A Payee is marked as a person or a business. A UPI payment to an individual's name is a person. (Built as, #50: a person, a business, or unknown. Business evidence in the name (a business word such as STORES or LTD, a gateway's star, a web address) makes a business. Otherwise the bank's own marker decides: a merchant's UPI handle, a card payment, a mandate, a standing instruction or a toll is a business; a UPI payment to plain words (any script, initials kept) is a person. Plain words with neither are unknown: no People Category and no cloud model. A Full Member can change any of these.)
- **CAT-4** A Full Member can rename a Payee, or merge two Payees into one. Their aliases and Transactions follow.

### Categories

- **CAT-5** The Almirah has one two-level Category list. It ships with a built-in India-tuned list, including income Categories, and any Full Member can edit it.
- **CAT-6** A Transaction has at most one Category. A Transfer has none.
- **CAT-7** A Category is chosen in this order: the Payee's rule, set by a Member; the built-in merchant list; signals in code (salary from the narration); the hourly job's model, for a Payee with no rule.
- **CAT-8** A model's Category is applied at once and marked "suggested".
- **CAT-9** When a Member changes a Transaction's Category, the app offers "always for this Payee". Accepting sets the Payee's rule and applies it to that Payee's past Transactions whose Category a Member has not set. (Built as, #50: at once for the Transactions that Member sees; the others, such as their Guardians' view of a Private Account, when the Categorise job next runs as their Members, within the hour, whether or not a model answers. Any Member who sees the Payee may set its rule. The same run names any Transaction that has no Payee yet, a page at a time, such as those an upgrade left.)
- **CAT-10** A Transaction above ₹10,000 with a suggested Category raises a Review item. (Built as, #50: kind `finance.category`, for the Member whose inbox the alert came from, or for whoever sees the Transaction when the Categorise job raises it while running as another Member. The answer is a Category, perhaps always for the Payee. Whenever the suggestion stops being one (a Member chose, a rule came), its Review items go, whoever they were for. A refund never raises one: it takes its purchase's Category. Only rupee amounts count.)
- **CAT-11** Deleting a Category moves its Transactions to its parent, or to Uncategorised. (Built as, #50: Payee rules and suggestions move the same way, for every Member's records. A group is deleted only once it is empty; "Uncategorised" and "Uncategorised › People" cannot be deleted. Uncategorised is no Category at all.)

### Payments to people

- **CAT-12** A payment to a person Payee with no rule gets the Category "Uncategorised › People". No model guesses it.
- **CAT-13** The Almirah asks the Spender, in Notifications, what the payment was for. Answers are one tap: the likeliest Categories, and "Pick another". (Built as, #51: asked about a debit in rupees to a person Payee, or to an unknown one (plain words the bank did not mark: decided in build, as the spec was silent), whose Payee has no rule and whose Category no Member set, on a confirmed Account. Not asked about, or no longer, once it is a Transfer, a refund, or the payment of a Cycle the Spender sees, or once a Member set its Category or a rule came. It is a Review item held for the Spender: only they see it or count it, and only while they see the payment, so a Private Account's payment is asked only of a Spender who sees it. It is raised when the Spender's own write places or changes the payment, and otherwise when the hourly Categorise job runs as them (a payment first seen in another Member's inbox, a Spender changed by someone else, another Member's Category), with no model call. The likeliest Categories are what Members said of earlier payments to that person, then to people at all, then Household help, Gifts, Rent and Tuition. It is answered, never dismissed.)
- **CAT-14** With the answer, the Spender chooses "always for this person", which sets the Payee's rule, or "just this payment". (Built as, #51: the answer is a Member's Category on each payment the question covers (TXN-14), as `PATCH /transactions` sets one; "always" sets the rule on that Payee, on its side, as CAT-9 does. An answer that arrives after the payment stopped being asked about (a Member set its Category, a rule came, it was merged away) changes nothing and is refused with 409.)
- **CAT-15** Questions raised on the same day are shown as one item. A payment under ₹200 raises no question. (Built as, #51: one question for each person, however often they are paid while it is open, dated by its oldest open payment's date; the questions of one date are one item. A payment of ₹200 or more is asked about.)

### Bills

- **CAT-16** A Bill has a Payee, a schedule (monthly, quarterly, yearly, or a custom interval), an expected amount, an Owner, whether the amount is fixed, and an instruction id if it has one. (Built as, #52: a Bill is about one Account, the one it is paid from, or the credit card or loan it pays; its Owner and Private are that Account's. Its kind is a Payee's Bill, a card's, a loan's, or an Overdraft loan's interest. The schedule is monthly, quarterly, yearly or every so many days.)
- **CAT-17** A Bill is suggested from an email that states it: a standing instruction, an e-mandate, a NACH mandate or a biller's notice. The suggestion carries the Payee, amount, due date and instruction id. (Built as, #52: the rules that read an instruction id are ICICI's standing-instruction notice and payment, HDFC's e-mandate payment and HDFC's NACH debit. An upcoming notice suggests a Bill due on its date; a payment made under an instruction suggests one due a month after it. Only on a confirmed Account the alert names, as alerts are routed (TXN-8); an upcoming notice that comes first waits, and the daily Bills job tries it again. No biller's notice has a rule yet: no real one has been seen.)
- **CAT-18** A Bill is also suggested when one Payee has been paid at least three times at a steady interval (monthly within four days) with amounts within 20% of each other. (Built as, #52: the daily Bills job, run as each Member, looks at the last 400 days of debits from each Account they see, by Payee and currency, leaving out Transfers and payments refunded in full. A run is the latest at least three payments a month apart; a payment of another amount between them (a deposit beside the rent) does not break it, and one of about the same amount means frequent buying, not a Bill. The Bill is fixed when every amount in the run is the same, and next due a month after the last. Review finding 11.)
- **CAT-19** A suggestion becomes a Bill only when a Member confirms it. A dismissed suggestion is not made again for that Payee. (Built as, #52: a suggestion is a Bill with status `suggested`, listed in Notifications, not a Review item: one inferred from payments has no single Capture to hang an item on. Dismissed, it is kept, and no suggestion is made again on that Account for its Payee or its instruction id; a Bill under one instruction id is never taken for another's, though their Payee is the same. A Bill's Payee follows its Account's side when the Account changes, and the Payee it is merged into; a Bill names its Payee only to a Viewer who sees it. A Member may change its fields as they confirm it; with no due date of its own, they give one.)
- **CAT-20** A credit card Account has a Bill of its own. Each Cycle's amount is the total due on that statement. (Built as, #52: the daily Bills job suggests it for each confirmed credit card. Until statements are read (#48), its amount is the Member's; an expected amount of 0, not known yet, is not checked when a payment is matched. A payment is a credit on the card, or a Transfer into it.)
- **CAT-21** A Member can add, edit, pause or delete a Bill by hand. (Built as, #52: in the app, the Payee is chosen from the Payees of the Account's payments; the interval may be every so many days; editing covers name, Payee, amount, fixed or not, interval, and an Overdraft loan's interest rate.)
- **CAT-29** A loan Account has a Bill of its own. For a plain loan it is the EMI, a fixed Bill paid by a Transfer into the loan. For an Overdraft loan it is the monthly interest: it is not fixed, any interest entry in that Account pays its Cycle, and its expected amount is what is owed times the yearly rate divided by twelve, or the last charge when no rate is known. The expected amount is worked out again whenever what is owed changes. (Built as, #52: loans and Overdraft loans get their Bill as a suggestion from the daily Bills job; an EMI is fixed. Loan fields (TXN-4) are not built, so the yearly rate is set on the interest Bill (`rateBp`, basis points). What is owed is the newest Balance snapshot plus the debits and less the credits after it. An interest entry is any debit on the Overdraft loan that is no Transfer (ADR 0003). The estimate is worked out again whenever a Transaction on the Account is classified, and when the rate changes.)

### Cycles

- **CAT-22** A Bill has Cycles. A Cycle has a due date, an expected amount and a status: upcoming, due, paid, overdue or skipped. (Built as, #52: each Cycle's date comes from the Bill's schedule counted from its anchor, the first due date: the 31st falls on the last day of a shorter month and on the 31st again after; 29 February comes back in a leap year. A notice moves one Cycle's due date, never the schedule.)
- **CAT-23** An "upcoming payment" Capture, or a biller's notice, sets the amount and due date of the matching Cycle. (Built as, #52: a Cycle due on the notice's very day is the one it is about: only its amount changes, and only while it is open and no Member set it. Otherwise the matching Cycle is the open one, not set by a Member, nearest the notice's date and within 15 days of it; with none, the notice adds a Cycle on its date. A suggestion takes the amount and date instead.)
- **CAT-24** A Transaction pays a Cycle when it has the same Payee or instruction id, falls within five days of the due date, and is within 20% of the expected amount. A fixed Bill needs the exact amount. (Built as, #52: a Payee's Bill is paid by a debit from its Account; a card's or a loan's by money into it, a credit on it or a Transfer into it. A payment marks a Cycle paid only when everyone who can see the Bill can see every leg of the payment, both Accounts of a Transfer included; otherwise the Cycle stays as it is, for everyone (ADR 0014). The one rule serves matching, a Member's link and Review. When an Account's Owner or Private changes, Cycles paid by a payment that no longer meets it open again (at once for what that Member sees, and at the daily Bills job for the rest); paid with no payment, a Member's own word, stays. A payment is matched as a whole: either leg of a Transfer may pay, and linking or unlinking a Transfer matches its legs again. A refund pays no Bill, and a payment refunded in full stops paying. When two or more Cycles fit, the Capture waits in Review, kind `finance.bill-payment`, for its inbox's Member, who picks the Cycle or none; none is kept on the Transaction. A Transaction that changes (merged, paired, absorbed) is matched again, and one absorbed hands a Member's link to the survivor; a Cycle a Member set is never changed by code.)
- **CAT-25** A Cycle becomes due three days before its due date, and overdue the day after it, unless paid. (Built as, #52: worked out when it is read, from today in the Almirah's time zone (OPS-6); only paid and skipped are stored. The daily Bills job, on the jobs table, starts each confirmed Bill's next Cycle once its last is due; a paused Bill gets none.)
- **CAT-26** A Member can mark a Cycle paid, link it to a Transaction, or skip it. (Built as, #52: or open it again. A Transaction is linked only with paid, to one Cycle, and only under CAT-24's rule. In the app: mark paid, link a payment of the Bill's Account within 15 days of the due date, skip, or reopen.)

### Reminders

- **CAT-27** The iOS app schedules a local notification for each Cycle the Viewer can see: when it becomes due, and when it becomes overdue. It reschedules them whenever it refreshes. (Built as, #52: the server gives each reminder's instant, 9:00 in the Almirah's time zone on the day a Cycle becomes due and the day it becomes overdue. Every reminder says only "A Bill is due": no name, amount or Account, so a lock screen tells nobody anything; the detail is shown only once the app is opened and the Member is signed in. Pending reminders are cleared on sign-out and whenever a different Member signs in, and replaced one list at a time, only by the newest answer, so an older answer cannot put back what was cleared. Rescheduled on every move between sections, when the app comes to the front, and after a Bill or a Cycle changes. At most the 60 earliest, as iOS keeps 64. Not yet run on a phone.)
- **CAT-28** The web app shows the same items in Notifications. (Decided in build, owner to confirm, #52: reduced scope. No Web Push and no push service in v1 (ARCHITECTURE, "Not in v1"; ADR 0010). On iOS the app schedules local reminders (CAT-27). In the web app, due and overdue Cycles are listed in Notifications and counted on Home while it is open; there is no reminder while it is closed. The badge on the bar still counts Review items only.)

## Data

| Table | Holds | Visibility |
|---|---|---|
| `payee` | name, person, business or unknown, Category rule, the model's suggested Category, who named it (code, model, Member), and its side: the Almirah's shared Payees, or one Person's Private ones | Owner and Private: a Private Account's Transactions use their Owner's Private Payees, any other Transaction the shared ones. Also seen through a Transaction the Viewer sees that names it; until one does, only by the Member whose Transaction made it |
| `payee_alias` | raw text, Payee, who decided (code, model, Member), whether it waits for a model and which (any, or a local one only) | seen only through the Transactions that carry that raw name; one no Transaction carries, with its Payee |
| `category` | name, parent, income or expense, the key of a built-in one | shared by the Almirah: every Member reads it and picks from it; only a Full Member changes it |
| (no table) | the built-in merchant list: name pattern, Payee name, Category key. Built as a data file, `areas/finance/builtin-merchants.ts`, beside the built-in Category list, `builtin-categories.ts` | not family data |
| `bill` | the fields in CAT-16, status (suggested, confirmed, paused, dismissed), the due date a suggestion carries, an Overdraft loan's yearly rate | inherits from its `account` (built in #52: it has no Owner or Private of its own) |
| `cycle` | Bill, the day its schedule gives it, due date, expected amount, status (open, paid or skipped; upcoming, due and overdue are worked out), paying Transaction, whether code or a Member set it | inherits from `bill`; its paying Transaction is named only to a Viewer who sees it |
| (no table) | the question about payments to people. Built as, #51: worked out from the payments still open (CAT-13); the answer is the Transactions' Category and the Payee's rule. Each item is a `review_item` of kind `finance.payee-question` on the Capture of its day's first payment | held for the Spender |

A Payee is shared, but a Viewer only ever sees Payees through Transactions and Bills they are allowed to see. (Built as, #50: Payees are kept apart by side, below, and a Transaction `governs` its Payee and the alias it was named by. The privacy suite proves a Private payment's Payee, alias and rule reach nobody else, beside a shared Payee of the same name, and that the two cannot be merged.)

## API

| Endpoint | Does |
|---|---|
| `GET /api/finance/payees`, `PATCH /:id`, `POST /:id/merge` | Payees (each with its aliases and rule); renaming, person or business, and merging `{ into }` are for Full Members |
| `GET /api/finance/categories`, `POST`, `PATCH /:id`, `DELETE /:id` | The Category list; changes are for Full Members. A Transaction's Category is set with `PATCH /api/finance/transactions/:id` `{ categoryId, always }` |
| `GET`/`POST /api/finance/review/:id` | Answer "what was this for?" through Finance's Review route (built as, #51): the view lists `questions` (each a Payee, its open payments and the likeliest Categories) and `categories`; the answer is `{ payeeId, categoryId, always }`. `DELETE /api/review/:id` refuses one with 409 |
| `GET /api/finance/bills`, `POST`, `PATCH /:id`, `DELETE /:id` | Bills, each with its Cycles, the Almirah's `today`, and `reminders` (each an `id` and the instant `at`, CAT-27); `?persons=` keeps the Bills of those Persons' Accounts (Home, APP-8). `PATCH` takes `paused` and `rateBp` too |
| `POST /api/finance/bills/suggestions/:id/confirm`, `…/dismiss` | Bill suggestions |
| `PATCH /api/finance/cycles/:id` | `{ status: paid, skipped or open, transactionId }`: mark paid, link (with paid only), skip, reopen |

## Screens

- **Finance → Bills:** due and overdue first, then upcoming; each Bill's past Cycles.
- **Transaction:** Category with a "suggested" mark, and "always for this Payee" on change.
- **Notifications:** "what was this for?", Bill suggestions, due and overdue Cycles, large suggested Categories. (Built as, #52: Bills is its own group, after Proposed Accounts; a payment that could pay several Cycles is a Review item. Built as, #51: "what was this for?" is a Review item: each person's payments in words, "Just this payment" or "Always for <name>", a button for each likeliest Category, and "Pick another" with the whole list.)
- **Manage → Categories:** edit the list.

## Acceptance

1. A raw name already in the alias table resolves with no model call.
2. A Payee with a rule gets its Category with no model call.
3. A Member's correction with "always" re-categorises that Payee's past Transactions, except those a Member set by hand.
4. A UPI payment to a person gets "Uncategorised › People" and raises one question for the Spender, not for other Members.
5. Answering "always for this person" categorises the next payment to them with no question.
6. Five such payments in a day show as one Notifications item. One of ₹150 raises none.
7. A standing-instruction email produces a Bill suggestion carrying its Payee, amount, due date and instruction id.
8. Three monthly payments to one Payee produce a Bill suggestion. Two do not.
9. A payment four days after the due date, 10% above the expected amount, marks the Cycle paid. For a fixed Bill it does not.
10. An unpaid Cycle shows as overdue the day after its due date.
11. A Transfer never receives a Category or a Category suggestion.
12. After a withdrawal from an Overdraft loan, the expected amount of its next interest Cycle is higher than before. The interest entry on the next statement marks that Cycle paid, whatever its amount.

## Open questions

1. **The built-in Category list and merchant list** are written at build time, with the owner reviewing them then.
2. **Every threshold here** (₹10,000, ₹200, three repeats, four and five days, 20%) is a starting value, untested on real data.
3. **Shared Payee names.** A Payee's name is visible to any Member who has a Transaction with it. A Private Account's Payee that nobody else uses stays unseen in practice, but the alias and rule tables are shared. Is that acceptable? **Decided in build, owner to confirm (#50):** Payees are split by privacy. A Transaction on a Private Account uses Payees owned by that Account's Owner and Private; any other Transaction uses the Almirah's shared Payees. Matching, the alias table, Member rules, the model's answer and merging all stay on one side: a Private payment never matches, creates, renames, merges into or sets a rule on a shared Payee, nor the reverse. The built-in merchant list applies to both, so one shop may exist twice, once shared and once Private. When an Account's Owner or Private changes, its Transactions are named again on the new side; a Payee a Member set goes with them by name (TXN-14). An alias is seen only through the Transactions that carry its raw name.
4. **HDFC's card alert and e-mandate alert for one payment** (note from #42 on #52): once a confirmed Bill holds that mandate, the pair could merge by itself. Not built in #52: the second alert still waits in Review as a suspected duplicate (TXN-12).
