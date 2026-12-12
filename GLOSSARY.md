# Almirah

A self-hosted app a family uses to keep track of its health and wealth together, filled in mostly by automatic capture.

## Household

**Almirah**:
The shared household space a family's records live in. One self-hosted server holds one Almirah.
_Avoid_: Home, household, family, group, workspace

**Person**:
Anyone whose records an Almirah tracks: either a Member or a Dependent.
_Avoid_: User, profile, individual

**Member**:
A Person with a login to the Almirah: either a Full Member or a Limited Member.
_Avoid_: User, account

**Full Member**:
A Member who sees every record that isn't Private and can change what the Almirah shares, such as Sources, backups and People. Full Members are equal to each other.
_Avoid_: Admin, owner, adult, parent

**Limited Member**:
A Member who sees and manages only the records they own, such as a child or a parent with a login.
_Avoid_: Child account, junior, restricted user, guest

**Dependent**:
A Person tracked in the Almirah who has no login, such as a child or an elderly parent.
_Avoid_: Child, guest, sub-profile

**Guardian**:
A Full Member responsible for a Dependent or a Limited Member, who sees everything that person owns, Private records included.
_Avoid_: Parent, caretaker, manager

**Invite**:
A QR code and link a Full Member makes so that one more person can become a Member. It works once and expires after 24 hours.
_Avoid_: Invitation, join code, share link

**Setup password**:
What opens the `/setup` page on a fresh server: set by the operator in `.env`, or a code the server prints in its logs. It opens nothing once the first Member exists.
_Avoid_: Setup token, setup code, admin password

**Pairing token**:
The single-use code in the first-run QR code, shown once the setup password is right. It creates the Almirah once and expires after 5 minutes.
_Avoid_: Setup token, setup code

**Owner**:
The single Person, or the Almirah itself, a record belongs to. Almirah-owned records (a joint account, a family insurance policy) are never Private.
_Avoid_: Creator, author

**Private**:
A record visible only to its Owner and the Owner's Guardians. Records are visible to every Full Member unless marked Private.
_Avoid_: Hidden, locked, secret

**Scope**:
Whose records a view, total or question covers: one or more Persons, or the whole Almirah. It narrows what the Viewer is already allowed to see, and never widens it.
_Avoid_: Filter, context, profile

**Viewer**:
The Member a read is done for. Everything returned, including totals and AI answers, is filtered to what that Member may see.
_Avoid_: Current user, requester, principal

**Tool**:
A read-only function an Area gives Ask, such as `spending_summary`. It runs as the asking Member's Viewer, does every sum in code, and returns a result a model may read: masked, with no ids.
_Avoid_: Function, plugin, action

**Conversation**:
A Member's questions to Ask and its answers, with the records each answer linked. Held for that Member alone: no Guardian or other Member sees it, or that it exists.
_Avoid_: Chat, thread, session

**Anomaly**:
A Category whose Spending in a month is far from its median month of the six before (months before any Transaction are no history, and at least three are needed): at least 50% above or below it, and at least ₹1,000 away, at the day's rate in another Home currency. A rule in code, stated with every anomaly Ask reports and in every answer, never a model's judgement.
_Avoid_: Outlier, spike, unusual spend

**Synthetic Almirah**:
An invented family's Almirah, every name and amount made up, kept in the repo as one data file with no password in it. Ask's eval asks its questions of it, and `almirah demo` loads it into a fresh server to show the app without real data: a Demo Almirah.
_Avoid_: Demo data, fixture family, sample household

**Demo Almirah**:
An Almirah `almirah demo` filled with the Synthetic Almirah. It says so on every screen and on Status, refuses every real Source, and stays a demo: real data goes in a fresh Almirah.
_Avoid_: Sandbox, trial, sample install

**Test deployment**:
Two Almirahs on a home server, a Demo Almirah and an empty one for real data, each built from a chosen branch by `scripts/deploy-test.sh` and reached only at its own https address on the tailnet.
_Avoid_: Staging, preview, test instance

**Model setting**:
A job's model, written `provider:model`, whether it is local-only, and its fallback. Each AI job (Ask, Categorise, Discovery, Parse fallback) has one, and only a Full Member changes it, in Manage → AI models.
_Avoid_: Model config, AI preference

**Model trial**:
A model a Full Member chose for Ask, waiting on its eval: each changed model is asked Ask's questions about the Synthetic Almirah alone, as a job, within an allowance, and scored and priced. The old model stays until the Member confirms that run; cancelling leaves it, and a trial expires after a day or when Ask's setting changes.
_Avoid_: Test run, benchmark

**Spending cap**:
The most the Almirah spends on cloud models in a calendar month in its time zone, estimated from what each call's provider says it used and a dated price table, each call's worst case held before it is sent. Full Members see spend in whole dollars to the end of yesterday. At 80% every Full Member is told; at the cap no cloud model is asked until next month or a higher cap, and local models keep working.
_Avoid_: Budget, quota, limit

**Stand-in**:
What stands for a person's name in what a model is sent, such as "Person A" for a Person or "Payee B" for a Payee who may be a person. Each stands for one record, so two Persons with one name have two. The answer the Member reads has the names back.
_Avoid_: Handle, alias (a Payee's raw name), pseudonym, placeholder

**Figure**:
A number in an Ask answer: an amount, a count, a percentage or a date. Only a figure a tool result declared, as the server wrote it, may be shown.
_Avoid_: Number, value, stat

**Get started card**:
The checklist on a Member's Home that takes them from sign-in to a useful Almirah. Each step links to the screen that does it and is done, to do or skipped, worked out from that Member's own records; only their dismissing it and the steps they skipped are kept. The first Member's starts at backups; an invited Member's at connecting Gmail.
_Avoid_: Onboarding wizard, setup flow, tour

**Offline copy**:
What a device keeps so the app opens read-only when its server cannot be reached: the last answer to each kept read (named in one list), and the pinned and recently opened Documents, up to 200 MB. It belongs to one server and one signed-in Member on one device, starts afresh each time the server is reached again, is shown for at most 7 days after the last contact with the time it was last updated, and is erased whenever a session ends on the device. Ask is never in it.
_Avoid_: Cache, sync, offline mode

## Areas

**Area**:
A self-contained part of life the Almirah manages, such as Finance or Health.
_Avoid_: Module, vertical, domain, plugin

## Finance

**Account**:
Anything with a balance held at an institution, in one currency: a savings or current account, credit card, deposit, loan, Overdraft loan, wallet, investment or retirement account, cash, or another asset valued by hand. All of a Person's mutual funds form one investment Account.
_Avoid_: Wallet (except the kind), folio, portfolio

**Proposed Account**:
An Account the Almirah has inferred from Captures and not yet confirmed. It is visible only to the Member whose inbox it came from, until they set its Owner and Private.
_Avoid_: Draft account, pending account, detected account

**Identifier**:
What routes a Capture to an Account: an account's or a card's last four digits, a UPI ID, or a tag number. A card's identifier can name the Person who holds the card.
_Avoid_: Account number, handle, alias

**Overdraft loan**:
A loan Account the borrower can pay into and draw from, up to a limit the lender lowers over time. It holds Transactions like a bank account, and what is owed is its balance: the limit less the surplus parked in it. Each interest entry is spending; money paid in or drawn out is a Transfer.
_Avoid_: OD account, home saver, flexi loan, credit line

**Available to withdraw**:
An Overdraft loan's surplus: its limit less what is owed on a day. Shown on the Account, never added to net worth, because it already lowers the debt.
_Avoid_: Surplus balance, headroom, drawing power

**Transaction**:
One canonical movement of money in an Account, merged from one or more Captures. It inherits Owner and Private from its Account.
_Avoid_: Entry, activity, record

**Spender**:
The Person who made a Transaction, which can differ from the Account's Owner (an add-on card).
_Avoid_: Payer, cardholder, user

**Transfer**:
Money moved between two of the Almirah's own Accounts, such as paying the credit card bill or an SIP: a debit, and the credit it became in the other Account. Into an investment or loan Account it is one-sided, a debit and the Account it went into, until a real credit is seen there. It is never spending, and is seen only by a Viewer who sees each side and that Account.
_Avoid_: Internal payment, self-transfer

**Refund**:
A credit that gives back money an Account paid someone: it reduces spending in its own period.
_Avoid_: Reversal, cashback, chargeback

**Spending**:
A period's debits minus Refunds, leaving out Transfers, over the Accounts the Viewer sees and counts in totals.
_Avoid_: Expenses, outgoings, burn

**Category**:
The single label a Transaction's spending or income falls under, from the Almirah's editable two-level list.
_Avoid_: Tag, bucket, envelope

**Bill**:
An expected recurring payment with a schedule and an expected amount, matched to the Transaction that pays each Cycle. A Bill is about one Account, the one it is paid from, or the credit card or loan it pays, and is seen exactly as that Account is. Until a Member confirms it, it is a suggestion.
_Avoid_: Subscription, recurring transaction, standing instruction

**Cycle**:
One occurrence of a Bill, with a due date, an expected amount and a status: upcoming, due, paid, overdue or skipped.
_Avoid_: Instance, installment, period

**Instruction id**:
The id of a standing instruction, e-mandate or NACH mandate (an SI id, a Mandate ID, a UMRN), which names every payment made under it. It suggests a Bill and matches its Cycles; it is never a payment's reference.
_Avoid_: Mandate reference, SI number

**Payee**:
The cleaned-up counterparty of a Transaction, such as Swiggy for "SWIGGY*BLR 5521". Category rules attach to Payees. A Payee is a person, a business, or not yet known. Payees are kept apart by privacy: a Private Account's Transactions use their Owner's Private Payees, all others the Almirah's shared ones, so one shop can be a Payee on each side.
_Avoid_: Merchant, vendor, counterparty, beneficiary

**Payee question**:
"What was this for?": what the Almirah asks a Spender about their payments to a person, or to a name that may be one, whose Payee has no rule. One question a person while it is open; a day's questions are one Review item. Only payments of the last 90 days are asked about. Answered for the payments shown only, or always for that person.
_Avoid_: Prompt, nudge, person question

**Payee alias**:
A raw name as an alert or statement writes it, such as "SWIGGY*BLR 5521", and the Payee it is. Only ever said of Payees: an Account's is an Identifier.
_Avoid_: Raw payee, mapping

**Suggested Category**:
A Category the Categorise job's model chose, applied at once and marked as a suggestion until a Member sets one.
_Avoid_: Guess, auto-category

**Balance snapshot**:
An Account's balance on a given date, taken from a statement, an alert or entered by hand. An other asset's value is only these: each holds from its date until the next. One a Member entered they can move, correct or delete; a statement's or an alert's stays. One from INDmoney is marked so; on one day a Member's own value wins over it, and it is kept and shown beside.
_Avoid_: Statement balance, checkpoint

**Instrument**:
A tradable thing identified by its ISIN or ticker: a stock, an ETF, a mutual fund scheme.
_Avoid_: Security, asset, scheme, ticker

**Holding**:
The units of one Instrument in an investment Account on a given date.
_Avoid_: Position, investment, lot

**Asset class**:
What an Instrument invests in, for exposure: equity, debt, gold, and so on. v1 groups Holdings by what the Instrument is (shares, funds and ETFs, government bonds, other securities), from its ISIN, until public classifications arrive.
_Avoid_: Category (that is a Transaction's), segment

**Holding set**:
An investment Account's Holdings on one day. From a statement, it carries the value the statement states and the Document it came from; from the investment Transactions of an Account no statement covers (US stocks, from INDmoney's emails or a Member), there is one for each day anything moved, with no stated value or Document. A newer set is the Account's Holdings from its day on; earlier ones are history.
_Avoid_: Snapshot (that is a backup), Balance snapshot (that is a dated balance), import, batch

**Investment Transaction**:
Units of one Instrument bought, sold, or moved into or out of an investment Account on a day, or a dividend, with the amount where one is stated: from a CAS's own month of transactions, INDmoney's US stock emails, or a Member. Cost basis and XIRR are worked out from them.
_Avoid_: Trade, order, lot, Transaction (that is money on an Account)

**Unexplained units**:
Units a Holding has that no Investment Transaction explains, because they were held before the oldest statement or email. Their cost is "not known" until a Member gives it, and no return is shown while any are held.
_Avoid_: Legacy units, opening balance

**Worked out from emails**:
A Holding's units added up from INDmoney's trade emails rather than read from a statement. Said, as "not checked", on every figure that uses them until its Member (or the INDmoney Cross-check) confirms the units as of a day; until then no XIRR is shown for it.
_Avoid_: Estimated, derived holding

**Opening position**:
US stock a Member says an Account held on a day before INDmoney's emails begin, with its cost if known, entered by hand.
_Avoid_: Import, initial holding

**Market data feed**:
A public source of prices or exchange rates the Almirah fetches each day, such as NSE's closing prices, AMFI's NAVs or RBI's USD/INR rate. Not family data, and not a Source: nothing in it is about the family.
_Avoid_: Source (that is where family data comes from), price API

**History window**:
The fixed span of past days whose public price files the Almirah fetches: from 1 January of last year to today, whatever is held and since when, so no request says what the family holds. Earlier days have no price.
_Avoid_: Backfill range, lookback

**No current price**:
A Holding's tag when its feed has no price for the most recent trading day. It keeps its last known value, marked old, and that value stays in totals, which say how many such Holdings they include.
_Avoid_: Stale, out of date

**Account value**:
What one Account adds to net worth on one day, in the Home currency, debts below zero; stored once a day and worked out again when a fact behind it changes. Net worth for a past day is the sum of these.
_Avoid_: Balance (that is a Balance snapshot's), valuation

**Home currency**:
The single currency the Almirah reports totals in. Other currencies are converted at each day's rate.
_Avoid_: Base currency, reporting currency, default currency

## Capture

**Source**:
A place records enter the Almirah from, such as a Member's alert emails, an uploaded statement or CAS, or an Aggregator.
_Avoid_: Integration, connector, feed, provider

**Tracked sender**:
An email sender whose messages the Almirah reads, on one list shared by all Members.
_Avoid_: Filter, whitelist, known sender

**Discovery**:
The daily job that reads the From and Subject of a Full Member's new mail, never a body, never sends it to a cloud model, and suggests a likely sender no one Tracks to that Member alone, as a Review item answered Track, Ignore or Ask later. Each Member can turn it off; it never runs for a Limited Member.
_Avoid_: Scanning, sender detection

**Dismissed sender**:
A sender a Member answered Ignore (never suggested to them again) or Ask later (mail received in the next 30 days does not suggest it again). Their own: no one else sees it, and it changes nothing for others.
_Avoid_: Blocked sender, blacklist

**Verdict**:
What the hourly job does with mail no rule read, remembered per sender and normalised subject on one table shared by the Almirah: read it, or ignore it. Decided by a rule, the keyword check, a model, or a Member, who can override it in Manage → Sources, where each Member sees the subjects of their own inbox and only a count of others'. A subject a model has read 5 bodies under is flagged "needs a rule".
_Avoid_: Classification, label, filter

**Parse fallback**:
The hourly job's use of a model for mail no rule read: a Verdict from From and Subject, then fields from the masked body, kept only if they pass checks in code. One of the AI jobs, each with its own model setting.
_Avoid_: LLM parser, AI parsing

**Google client**:
The OAuth client a self-hoster makes once in their own Google Cloud project, so the Almirah can read Gmail. Its id and secret are stored as secrets.
_Avoid_: Google app, API key, credentials

**Cross-check**:
A comparison of the Almirah's own figures against an Aggregator's figures. Differences go to Review. The Aggregator never writes a Transaction or a Holding; its one write is an EPF, NPS or PPF value, kept as a Balance snapshot marked "from INDmoney" on the retirement Account it surely names (HLD-26). Agreement confirms units worked out from emails as of the day it was seen; a later disagreement, with no trade between, makes them read "INDmoney disagrees since" that day, and no XIRR is shown until they agree again.
_Avoid_: Sync, reconciliation, validation

**Capture**:
One raw item from a Source, such as an alert email, a statement row or a CAS line. Captures are kept and merged into Transactions or Holdings.
_Avoid_: Observation (a FHIR lab measurement in Health), import, raw transaction, event

**Kind**:
What a Capture is, named by its Area and type, such as `finance.alert.hdfc.upi-debit`. The kind decides which handler receives it. An upcoming kind, such as `finance.upcoming.icici.si`, is a payment that is due and not yet made: its Capture waits for its Bill and never becomes a Transaction.
_Avoid_: Type, template, format

**Rule**:
One anchored pattern for one sender and one email type, with made-up fixtures in the real wording, that turns a message into a Capture of one kind as it arrives.
_Avoid_: Template, regex, filter

**Statement**:
A bank's or card issuer's list of one Account's rows over a period, with its opening and closing balances. It arrives as a Document and is read by its reader in the one statements job, one per bank and file format, which tells a withdrawal from a deposit by where the amount sits on the page. Each row becomes a Capture; the closing balance becomes a Balance snapshot.
_Avoid_: E-statement, passbook, bank export

**Document**:
A file kept in the Almirah, such as a statement, a CAS or a lab report, with its own Owner and Private flag, and the Captures read from it.
_Avoid_: Attachment, file, upload

**Pinned Document**:
A Document a Member chose to keep on their devices for offline use. A pin is that Member's alone and lasts while they see the Document.
_Avoid_: Favourite, starred, saved

**Review**:
The queue of Captures that need a Member's decision: unmatched, low confidence, or a suspected duplicate.
_Avoid_: Inbox, triage, pending

**Review item**:
One Capture in Review, raised by the Area its kind names, for the Member it is meant for: they alone see it, and only while they can see its Capture. The Area's view decides it; an item can be dismissed, except a suggested sender and a Payee question, which take an answer.
_Avoid_: Task, ticket, alert

**Aggregator**:
A third-party app that already collects a Person's accounts and holdings, such as INDmoney or a bank's all-accounts view. To the Almirah it is a Source, not a finance engine.
_Avoid_: Tracker, finance app, finance engine

## Backups

**Backup target**:
A place off the server that backups go to, such as Google Drive, a Backblaze B2 bucket or a USB disk: one rclone remote and a folder on it. A Full Member adds targets; everything sent to one is encrypted with the backup password.
_Avoid_: Destination, remote, backup location

**Backup password**:
The password everything sent to a backup target is encrypted with. Set once by a Full Member, who must keep it, for instance in a password manager: without it no backup can be restored.
_Avoid_: Encryption key, master key, passphrase

**Snapshot**:
A consistent copy of the Almirah's database, with the master key beside it, sent to every backup target and named by when it was taken. It is finished once its completion marker is written; a restore starts only from a finished one. Not a Balance snapshot.
_Avoid_: Backup file, dump, export
