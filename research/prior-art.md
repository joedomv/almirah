# Prior art: what Almirah can borrow from self-hosted finance and health tools

Researched 2026-11-26 for issue #3. Sources are primary: project repos, the GitHub API (`archived`, `pushed_at`, `license`), official docs and schema files.

**Answer.** None of these tools fits Almirah's household model: Members and Dependents, an Owner that can be a Person or the whole Almirah, and Private records visible only to the Owner and Guardians. Adopting any of them as the base app would mean fighting its tenancy model. The parts worth borrowing are:
- **casparser** (MIT, active), used as a library for CAMS/KFintech/NSDL/CDSL CAS PDFs.
- **Sure** (the fork of Maybe), whose `owner_id` + `account_shares` design is a schema idea.
- **ReBIT Account Aggregator** schemas for finance field names, and **ABDM FHIR R4** for health.

Everything else is AGPL/GPL. We can study those projects for ideas, but we cannot copy their code unless Almirah adopts a compatible license.

## Comparison

| Project | Does | Household / multi-person | Ownership model | License | Health (2026-11) | Almirah verdict |
|---|---|---|---|---|---|---|
| Firefly III | Double-entry personal finance (PHP/Laravel) | Many users, but each has separate books; sharing "not yet finished" | Everything belongs to a `UserGroup` ("financial administration"); roles via `GroupMembership` | AGPL-3.0 | Active; v6.7.9 on 2026-10-11 | Idea: account types and double entry. Fight: per-user isolation |
| Actual Budget | Local-first envelope budgeting (Node, SQLite + sync server) | Multi-user needs OpenID; access is per budget file; Basic/Admin roles | Budget file is the unit; no per-account owner | MIT | Very active; v26.11.0 on 2026-11-02 | Idea: `imported_id` dedup, local-first sync. Fight: no holdings, file-level sharing |
| Ghostfolio | Investment portfolio tracker (NestJS, Postgres, Redis, Prisma) | One portfolio per user; read-only `Access` grants (Public/Private/MCP) | `Account` keyed `[id, userId]`, so one user only | AGPL-3.0 | Very active; 3.100.0 on 2026-11-15 | Idea: asset class/subclass enums, `Order` types. Fight: single owner, no Indian MF data source |
| Maybe Finance | Net-worth and personal finance (Rails, Postgres) | `Family` has many `users` (role, default `member`) | `accounts.family_id` only, no per-person owner | AGPL-3.0 | **Archived**, last push 2025-07-24, final v0.6.0 | Superseded by Sure |
| Sure (Maybe fork) | Same as Maybe, community maintained | Family + per-account owner + shares | `accounts.owner_id`; `account_shares` with `full_control`/`read_write`/`read_only` and `include_in_finances`; open PR #3709 adds `ownership_percentage` | AGPL-3.0 | Very active; pushed 2026-11-26 | **Best schema idea** for Owner/sharing. Fight: owner is a login user (no Dependents, no Almirah-as-Owner) |
| Fasten On-Prem | Self-hosted personal/family health records (Go, SQLite, FHIR) | Family accounts; admin/viewer roles; "multi-user features are a work in progress" | FHIR resources stored as JSON per user | GPL-3.0 | **Archived 2026-07-18**, last push 2026-02-13 | Idea: store FHIR JSON as is. Do not depend on it |
| casparser | Parses CAMS/KFintech (detailed and summary) and NSDL/CDSL CAS PDFs | n/a (library) | Statement has `investor_info` (PAN, KYC) and `folios`; folios have `schemes` (ISIN, AMFI code), schemes have `transactions` | MIT | Active; pushed 2026-11-23 | **Reuse as a library** |
| transaction-sms-parser | Regex parser for Indian bank/card/wallet SMS (TypeScript) | n/a | `{account:{type,number}, balance, transaction:{type,amount,merchant,referenceNo}}` | MIT | Slow; pushed 2026-05-27, 62 stars | Reference/test corpus; maybe reuse |
| PennyWise AI | Android app that parses Indian bank SMS on device (Kotlin) | Single user, no accounts or sync | Per-sender `BankParserFactory` | AGPL-3.0 | Active; pushed 2026-11-26 | Idea: parser-per-sender-ID design. Do not copy code |
| xfina | Rust/WASM/PyPI parser for Indian bank, card, MF and broker statements into ReBIT-style JSON | n/a | ReBIT-compliant JSON | Apache-2.0 | Young; v0.10.0 on 2026-10-24, 5 stars | Watch, maybe trial |

## Finance tools

### Firefly III
- What it is: "A free and open source personal finance manager. No AI, no cloud and privacy-friendly", with double-entry bookkeeping ([repo](https://github.com/firefly-iii/firefly-iii)). AGPL-3.0, last push 2026-11-26, latest release v6.7.9 on 2026-10-11 ([API](https://api.github.com/repos/firefly-iii/firefly-iii), [release](https://api.github.com/repos/firefly-iii/firefly-iii/releases/latest)).
- Data model: 14 account types, including Asset, Expense, Revenue, Cash, Credit card, Loan, Debt, Mortgage, Initial balance and Reconciliation ([AccountTypeEnum.php](https://raw.githubusercontent.com/firefly-iii/firefly-iii/main/app/Enums/AccountTypeEnum.php)). Accounts, transaction groups/journals, budgets, bills, tags and rules all belong to a `UserGroup`. Users join a group through `groupMemberships`, and at least a `READ_ONLY` role is needed to see a group ([UserGroup.php](https://raw.githubusercontent.com/firefly-iii/firefly-iii/main/app/Models/UserGroup.php)).
- Household support: one installation supports many users, each with a separate administration. The docs say sharing an administration "is not yet finished work" and that for now you would share the login ([multi-user docs](https://docs.firefly-iii.org/how-to/firefly-iii/features/multi-user/), [administrations](https://docs.firefly-iii.org/explanation/financial-concepts/administrations/index.md); these returned 403 to direct fetch, so the quotes come from search snippets).
- Borrow: modelling expense and revenue counterparties as accounts (double entry) gives clean transfers and reconciliation. Fight: there are no holdings or NAV, and the household feature is unfinished.

### Actual Budget
- What it is: "A local-first personal finance app", Node, MIT, last push 2026-11-26, v26.11.0 on 2026-11-02 ([repo](https://github.com/actualbudget/actual), [API](https://api.github.com/repos/actualbudget/actual)).
- Data model: accounts have `offbudget` and `closed`. Transactions have `subtransactions` (splits), `transfer_id`, `cleared` and `imported_id`. `importTransactions` never adds the same `imported_id` twice and otherwise fuzzy-matches on amount, date and payee ([API reference](https://actualbudget.org/docs/api/reference)). The API docs mention no holdings or securities.
- Sync: data lives both on the device and on the server. Optional end-to-end encryption, but "bank sync tokens ... are not covered by end-to-end encryption". The docs also advise: "avoid simultaneous usage of the same budget file" ([sync docs](https://actualbudget.org/docs/getting-started/sync/)).
- Household support: requires an OpenID provider. Basic and Admin roles. Access is granted per budget file; there is no per-account permission ([multi-user docs](https://actualbudget.org/docs/config/multi-user/)).
- Borrow: the `imported_id` plus fuzzy-match dedup rule, which we need when the same transaction arrives by SMS, email and statement. Being MIT, its code could be reused. Fight: the whole file is the sharing unit, so a Private account is impossible.

### Ghostfolio
- What it is: an investment tracker for stocks, ETFs and crypto. Angular/NestJS/Prisma/Postgres/Redis, AGPL-3.0, last push 2026-11-26, 3.100.0 on 2026-11-15 ([repo](https://github.com/ghostfolio/ghostfolio), [API](https://api.github.com/repos/ghostfolio/ghostfolio)).
- Data model ([schema.prisma](https://raw.githubusercontent.com/ghostfolio/ghostfolio/main/prisma/schema.prisma)):
  - `Account` has the composite key `[id, userId]`, so each account belongs to exactly one user.
  - `Order` (activity) types are Buy, Sell, Dividend, Fee, Interest and Liability.
  - `SymbolProfile` sources are Yahoo, CoinGecko, EOD, FMP, Alpha Vantage, Google Sheets, Manual, Rapid API and Ghostfolio.
  - AssetClass values: Equity, Fixed Income, Liquidity, Commodity, Real Estate, Alternative Investment.
  - AssetSubClass includes Mutual Fund, ETF, Bond, Precious Metal and others.
  - `Access` (grantor `userId` to `granteeUserId`, with type Public/Private/MCP, scopes and expiry) lets someone view another user's portfolio.
- Household support: none beyond view grants ([README](https://raw.githubusercontent.com/ghostfolio/ghostfolio/main/README.md)). No data source for AMFI NAVs or CAS imports.
- Borrow: the asset class and subclass taxonomy, the activity types, and the scoped, expiring access grant (a good shape for Guardian or advisor access). Fight: single-user ownership is in the primary key.

### Maybe Finance, and its fork Sure
- Maybe is **archived**: "This repository is no longer actively maintained". Last push 2025-07-24, final release v0.6.0, AGPL-3.0, and "Maybe" is a trademark ([repo](https://github.com/maybe-finance/maybe), [API](https://api.github.com/repos/maybe-finance/maybe)).
- Maybe's schema: `users.family_id` (not null) and `users.role` (default `"member"`). `accounts.family_id` with polymorphic `accountable_type` and a virtual `classification` (asset or liability). No per-person owner ([schema.rb](https://raw.githubusercontent.com/maybe-finance/maybe/main/db/schema.rb)).
- **Sure** (`we-promise/sure`) is the community continuation. AGPL-3.0, last push 2026-11-26, 18k stars ([API](https://api.github.com/repos/we-promise/sure), [README](https://raw.githubusercontent.com/we-promise/sure/main/README.md)). Its schema adds `accounts.owner_id` and an `account_shares` table with permission `full_control` / `read_write` / `read_only` and an `include_in_finances` flag ([schema.rb](https://raw.githubusercontent.com/we-promise/sure/main/db/schema.rb)).
- Accountable types: Depository, Investment, Property, Crypto, Vehicle, OtherAsset, Loan, CreditCard, OtherLiability.
- Open PR [#3709](https://github.com/we-promise/sure/pull/3709) adds `ownership_percentage` (0-100) to accounts and shares, applied only when reading net worth.
- Sure shows the cost of retrofitting sharing: follow-up PRs fix leaks of unshared accounts and missing write checks, for example [#3869](https://api.github.com/search/issues?q=repo:we-promise/sure+account_shares+is:pr) (API write permissions, closed 2026-11-18) and #3548 (provider links, open).
- Borrow: this is the closest prior art to Almirah's Owner/Private model, so copy the *shape*: a household container, an owner per record, explicit shares with a permission level, and a flag for whether a record counts in household totals. Fight: the owner is a login user, so there are no Dependents and the household can't be an Owner. Lesson: build visibility in from day one (one `accessible_*` scope used everywhere) rather than bolting it on.

## Health tools

### Fasten On-Prem
- "An open-source, self-hosted, personal/family electronic medical record manager". Go, SQLite, GPL-3.0. **Archived 2026-07-18**, last push 2026-02-13 ([repo](https://github.com/fastenhealth/fasten-onprem), [API](https://api.github.com/repos/fastenhealth/fasten-onprem)).
- Stores FHIR resources as JSON. Its own README says it "is not able to import data from healthcare providers directly"; the options are manual entry or uploading FHIR bundles. Family support uses admin/viewer roles, and "multi-user features are a work in progress" ([README](https://raw.githubusercontent.com/fastenhealth/fasten-onprem/main/README.md)).
- Borrow: keep standards-shaped health records (FHIR JSON) and let a parent view a child's records. Fight: the project is dead, GPL, and US-centric, with no ABDM support.

### India health standard (context, not a tool)
- The ABDM FHIR R4 Implementation Guide by NRCeS, v6.5.0 (2025-05-08), defines DiagnosticReportRecord, PrescriptionRecord, OPConsultRecord, DischargeSummaryRecord, ImmunizationRecord, WellnessRecord, HealthDocumentRecord and InvoiceRecord ([IG](https://nrces.in/ndhm/fhir/r4/)). If Almirah stores health records as FHIR, these profiles are the India-native targets. HealthDocumentRecord fits "scanned PDF of a lab report".

## India-specific parsers and schemas

### casparser
- "Parser for Consolidated Account Statements (CAS) generated from CAMS/Karvy/Kfintech". It also handles NSDL/CDSL demat CAS, which gives holdings only, no transactions. MIT, last push 2026-11-23 ([repo](https://github.com/codereverser/casparser), [API](https://api.github.com/repos/codereverser/casparser)).
- Output is pydantic models, JSON (with JSON Schema files) or CSV. Top level: `statement_period`, `file_type`, `cas_type`, `investor_info`, `folios`; folios contain `schemes`, which contain `transactions` ([README](https://raw.githubusercontent.com/codereverser/casparser/main/README.md)).
- Transaction types: PURCHASE, PURCHASE_SIP, REDEMPTION, SWITCH_IN/OUT, DIVIDEND_PAYOUT/REINVEST, STT_TAX, STAMP_DUTY_TAX, TDS_TAX, SEGREGATION, GIFT_IN/OUT, REVERSAL, MISC, UNKNOWN.
- It includes an offline capital-gains calculator that outputs a Schedule 112A CSV. It now runs on pypdfium2 with "no GPL/AGPL dependencies". The PDF password is required.
- Verdict: **reuse directly** if Almirah's backend is Python or can shell out to it. A CAS is per PAN, so it maps naturally to one Person's holdings.

### Bank SMS and email parsers
- **transaction-sms-parser**: TypeScript, MIT, "a naive implementation using mostly regular expressions". Tested on Axis, ICICI, Kotak, HDFC, SC and IDFC accounts, several credit cards, and Paytm/Amazon Pay/Lazypay wallets. Last push 2026-05-27 ([repo](https://github.com/saurabhgupta050890/transaction-sms-parser), [API](https://api.github.com/repos/saurabhgupta050890/transaction-sms-parser)).
- **PennyWise AI**: Kotlin Android app, AGPL-3.0, active. A `BankParserFactory` maps each SMS sender ID to a bank-specific parser, and all processing stays on the device ([repo](https://github.com/sarim2000/pennywiseai-tracker), [API](https://api.github.com/repos/sarim2000/pennywiseai-tracker)).
- **xfina**: Rust, Apache-2.0, v0.10.0 (2026-10-24), only 5 stars. Turns Indian bank, card, MF and broker statements (PDF/Excel/CSV) into "ReBIT-compliant JSON" in the browser or via PyPI/npm ([PyPI](https://pypi.org/project/xfina/), [API](https://api.github.com/repos/xfina-dev/xfina)).
- None of these handles email. Bank alert emails will need our own parsers. The parser-per-sender pattern carries over.

### ReBIT Account Aggregator schemas
- The RBI tech arm's FI-type schemas (DEPOSIT, TERM_DEPOSIT, RECURRING_DEPOSIT, MUTUAL_FUNDS, ETF, EQUITIES, ...) are what Indian institutions emit through Account Aggregators.
- The deposit schema has `Holders type="SINGLE"|"JOINT"`, with holder `name`, `pan`, `nominee` (REGISTERED/NOT-REGISTERED) and `ckycCompliance`. Transactions have `type` CREDIT/DEBIT, `mode` CASH/ATM/CARD/UPI/FT/OTHERS, `txnId`, `narration`, `reference`, `valueDate` and `currentBalance` ([deposit spec](https://specifications.rebit.org.in/api_schema/account_aggregator/documentation/deposit.html), [api.rebit.org.in](https://api.rebit.org.in)).
- Verdict: use these names and enums for Almirah's own fields so that a future AA import, or an xfina import, is a direct mapping. Note that SINGLE/JOINT is Owner metadata, which supports the Owner model.

## What this means for Almirah's decisions

1. **Don't fork a base app.** Every candidate puts ownership somewhere other than where Almirah needs it: per user (Firefly, Ghostfolio), per file (Actual), or per family with login-only owners (Maybe/Sure). Almirah's Owner = Person | Almirah, plus Dependents, has no precedent here.
2. **The license choice gates reuse.** The best apps are AGPL-3.0 or GPL-3.0. MIT or Apache options: casparser, transaction-sms-parser, xfina, Actual. Firefly, Ghostfolio, Sure and PennyWise are for ideas only, unless Almirah itself goes AGPL.
3. **The schema to copy is Sure's:** a household container, `owner` on each record, `shares(person, permission)`, an "include in household totals" flag, and optionally an ownership percentage. Extend `owner` to allow the Almirah, and add Guardian-derived visibility for Private records.
4. **Use standard field names:** ReBIT AA for finance, ABDM FHIR profiles for health.
5. **Dedup is a core requirement**, not a nicety (Actual's `imported_id` + fuzzy-match rule), because SMS, email and statement imports overlap.

## Not checked
- I did not run any of the tools or test parser accuracy on real statements.
- Firefly's multi-user docs returned 403 to direct fetch; those quotes come from search snippets of docs.firefly-iii.org.
- The Sure `owner_id` target table was read from a schema summary. It is likely `users`; confirm before relying on it.
