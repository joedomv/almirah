# Almirah architecture (v1)

This is the map of the system: the parts, how they connect, and how data moves. It decides nothing. Each section links to the ADR that holds the decision and its reasons, and the ADR wins if the two disagree. Terms are defined in [`GLOSSARY.md`](../GLOSSARY.md).

v1 is the Finance Area for one family: spending, Bills, net worth and Holdings, filled in from email, with questions answered by AI.

## The system at a glance

```mermaid
flowchart LR
  subgraph Family
    iOS[iOS app<br/>Expo, via TestFlight]
    Web[Web app<br/>same Expo code]
  end
  subgraph Host["Home server: one Docker container"]
    Hono[Hono server<br/>/api · /setup · web app files]
    Core[Core modules]
    Fin[Finance Area]
    PDF[PDF child process<br/>pdf.js through unpdf]
    DB[(SQLite)]
    Docs[(Documents folder)]
    Keys["keys/master.key"]
  end
  iOS & Web -- HTTPS over Tailscale --> Hono
  Hono --> Core --> DB & Docs
  Fin -- registers with --> Core
  Core -- reads --> Keys
  Core -- opens each PDF in --> PDF
  Core -- Gmail API --> Gmail[Each Member's Gmail]
  Core -- per-job model --> LLM[Cloud or local LLM]
  Core -- MCP, optional, per Member --> IND[INDmoney]
  Fin -- daily public files --> Market[AMFI · NSE · BSE · NPS · RBI · FBIL · ECB]
  Fin -- with a key, per US ticker --> Tiingo[Tiingo]
  DB & Docs -- encrypted, rclone --> Backup[Backup targets]
```

- **One container** on any Linux box holds everything: the server, the web app's files and the background jobs. There is no second service and no cloud dependency. Each untrusted PDF is opened in a short-lived child process with memory and time limits. [ADR 0001](adr/0001-single-container-typescript-sqlite.md), [ADR 0010](adr/0010-packaging-and-remote-access.md)
- **One server holds one Almirah.** The server is the source of truth, and the apps keep a read-only Offline copy of what they last loaded ([ADR 0007](adr/0007-secrets-and-encryption-at-rest.md)): no second data model and no queue of writes.
- **Remote access is outside the app.** Tailscale (or Headscale) provides the network and HTTPS.

## Stack

| Layer | Choice | ADR |
|---|---|---|
| Server | TypeScript on Node 24, Hono; Node runs the `.ts` files directly | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Database | SQLite (better-sqlite3), accessed through Kysely, hand-written migrations | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Background jobs | A hand-written jobs table in the same SQLite file (`core/jobs`): claims, leases, retries, fixed-interval schedules | [0001](adr/0001-single-container-typescript-sqlite.md) |
| PDFs | pdf.js through `unpdf`, in a child process with limits; statement and CAS readers of our own | [0001](adr/0001-single-container-typescript-sqlite.md), [0002](adr/0002-own-finance-engine-agpl.md) |
| Client | Expo (React Native + web), typed through Hono's RPC client | [0009](adr/0009-areas-and-the-shared-core.md) |
| Sign-in | better-auth: password, optional passkey (web) and TOTP | [0004](adr/0004-sign-in-and-private-enforcement.md) |
| AI | Vercel AI SDK, a model per job, cloud or local (Ollama) | [0006](adr/0006-asking-questions-with-ai.md) |
| Reminders | expo-notifications: local reminders on the phone; no Web Push | [0010](adr/0010-packaging-and-remote-access.md), [0011](adr/0011-app-shell-and-navigation.md) |
| Backups | rclone with rclone crypt, to many targets; no Litestream (OPS-20) | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Licence | AGPL-3.0 | [0002](adr/0002-own-finance-engine-agpl.md) |

## Inside the server

The server is a **core** of deep modules, plus **Areas** that use them. An Area is a compiled-in folder with one `register(core)` function. The core never imports an Area, and Areas never import each other; a dependency-cruiser rule checks it. [ADR 0009](adr/0009-areas-and-the-shared-core.md)

```text
apps/server/src/
├── core/            shared by every Area
├── areas/finance/   the only Area in v1
├── setup/           the server-rendered first-run page
├── eval/            Ask's eval and the Synthetic Almirah
├── cli.ts           operator commands: restore, reset-password, demo
├── app.ts           mounts each Area's routes, so their types reach the client
└── main.ts          composition root: the one place that lists the Areas
apps/client/
├── app/             Expo Router routes, kept thin
├── core/            sign-in, the shell (bar, Home, scope chips), Notifications, Manage, Ask
└── areas/
    ├── index.ts     the compiled-in Areas, whose cards Home shows
    └── finance/     Finance screens, its home card, its Review item views
```

| Core module | Owns | ADR |
|---|---|---|
| People | Persons, Full and Limited Members, Dependents, Guardians, sessions, invites, leaving | [0004](adr/0004-sign-in-and-private-enforcement.md) |
| Visibility | `scoped(viewer)`, the only way to read data; table declarations; the privacy test suite | [0004](adr/0004-sign-in-and-private-enforcement.md), [0009](adr/0009-areas-and-the-shared-core.md) |
| Sources | Gmail, Tracked senders, the sender check, discovery, the hourly Parse fallback, uploads, INDmoney connections, Captures | [0005](adr/0005-v1-capture-sources.md), [0013](adr/0013-parsing-alert-emails.md) |
| Review | Review items, each held for one Member | [0005](adr/0005-v1-capture-sources.md) |
| Documents | Files stored by content hash, PDF passwords, the PDF child process | [0001](adr/0001-single-container-typescript-sqlite.md), [0008](adr/0008-shared-core-ready-for-health.md) |
| Jobs | The jobs table and its schedules | [0001](adr/0001-single-container-typescript-sqlite.md) |
| AI | Model settings per job, local-only, model trials, the spend cap, model jobs | [0006](adr/0006-asking-questions-with-ai.md) |
| Ask | The tool registry, "Ask about this", the step cap, figure checks, conversations | [0006](adr/0006-asking-questions-with-ai.md) |
| Secrets | The master key and encrypted secrets | [0007](adr/0007-secrets-and-encryption-at-rest.md) |
| Backups | Document copies, Snapshots, the weekly check, restore | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Onboarding | The Get started card's steps, from the core and each Area | [0012](adr/0012-onboarding.md) |
| Status | Jobs that failed, backups, prices and the release check, in words | [0010](adr/0010-packaging-and-remote-access.md) |

**What the Finance Area adds:** its tables, its alert rules and one handler per Capture kind, its statement and CAS readers, its model (merging, Transfers, Payees and Categories, Bills, Holdings, prices, net worth, the INDmoney Cross-check), its Ask tools, its routes and its screens.

## The data model

```mermaid
erDiagram
  ALMIRAH ||--o{ PERSON : has
  PERSON ||--o{ ACCOUNT : owns
  ALMIRAH ||--o{ ACCOUNT : "owns (joint)"
  ACCOUNT ||--o{ TRANSACTION : holds
  ACCOUNT ||--o{ HOLDING_SET : has
  HOLDING_SET ||--o{ HOLDING : holds
  ACCOUNT ||--o{ BALANCE_SNAPSHOT : has
  ACCOUNT ||--o{ BILL : "is paid from or by"
  CAPTURE }o--o| TRANSACTION : "merges into"
  DOCUMENT ||--o{ CAPTURE : yields
  TRANSACTION }o--o| PAYEE : to
  TRANSACTION }o--o| CATEGORY : in
  TRANSACTION }o--o| PERSON : "spent by"
  BILL ||--o{ CYCLE : has
  CYCLE |o--o| TRANSACTION : "paid by"
  HOLDING }o--|| INSTRUMENT : of
```

- **Captures merge into Transactions.** Every raw item from a Source is kept. The statement wins over alerts, and a Member's edits are never overwritten. [ADR 0003](adr/0003-finance-data-model.md)
- **Visibility sits on the Account.** Owner and Private are set there, and Transactions, Bills and Holdings inherit them. Spender is separate from Owner. [ADR 0003](adr/0003-finance-data-model.md)
- **The core is ready for Health.** Any record with an Owner and a Private flag works with the visibility filter, Documents are shared, and every record has a UUIDv7. [ADR 0008](adr/0008-shared-core-ready-for-health.md)
- **Money** is stored in minor units with a currency code: INR and USD in v1. [ADR 0003](adr/0003-finance-data-model.md)

## How data moves

### An email becomes a Transaction

```mermaid
sequenceDiagram
  participant G as Gmail
  participant S as Sources (core)
  participant F as Finance Area
  participant H as Hourly job
  participant M as Member
  S->>G: every 5 minutes: search for Tracked senders' new mail and Almirah/Include
  G-->>S: message ids
  S->>G: each message's metadata: sender, labels, Gmail's Authentication-Results
  alt not Tracked, not labelled Include, or labelled Skip
    S->>S: nothing fetched
  else allowed
    S->>G: the body
    S->>S: a one-time password: set aside, nothing kept
    alt the sender check fails
      S->>S: keep From, Subject and Date only, no attachments; ask its Member in Review
    else Gmail confirms the sender
      S->>S: run the registered rules (exact, no model)
      S->>G: attachments, unless the rule says not to
      S->>F: in one transaction: store the Capture, its fields masked, and route a rule's read to Finance by kind
      F->>F: merge into a Transaction, or Review when in doubt
    end
  end
  S->>G: after the commit: label Almirah/Processed or Almirah/Failed
  Note over S,H: mail no rule read stays as a new Capture, already labelled
  H->>H: hourly: subject table, keyword check, model verdict once per new subject
  H->>F: fields from the masked body, kept only if they pass checks in code
  F->>M: doubtful cases go to Review
```

Rules run on arrival and are exact. Gmail is labelled once the message is stored, so a message no rule read is labelled before the hourly job reads it. Parsing mail with a model happens only in the hourly Parse fallback, and its results count only after checks in code; other jobs use models too: Ask, Discovery (local models only), Categorise, and model trials. [ADR 0005](adr/0005-v1-capture-sources.md), [ADR 0013](adr/0013-parsing-alert-emails.md), [ADR 0014](adr/0014-categorising-and-detecting-bills.md)

### A statement becomes Transactions and a balance

```mermaid
sequenceDiagram
  participant D as Documents (core)
  participant F as Finance statements job
  participant B as Bills
  D->>D: an emailed or uploaded PDF, kept by its hash
  F->>D: every 5 minutes, as its Owner: extract the text in the PDF child
  F->>F: each reader in turn: bank, card or CAS statement
  alt everyone who sees the Account sees the Document
    F->>F: rows as Captures, merged; the closing balance as a Balance snapshot; Holdings as a Holding set
    F->>B: a card statement's total due sets its Bill's expected amount
  else
    F->>F: held in Review for the Document's Owner
  end
```

[TXN-25](spec/accounts-and-transactions.md), [HLD-8](spec/holdings-and-net-worth.md), [CAT-20](spec/categories-payees-and-bills.md)

### A Member reads data

Every request carries a session, which identifies the **Viewer**. Every query is built with `scoped(viewer)`, which applies the role, Owner, Private and Guardian rules. A Limited Member sees only the records they own. Routes, jobs that serve data and AI tools never get the raw database. Totals are computed per Viewer, and one that leaves something out is labelled "As visible to you"; a Limited Member's always are. [ADR 0004](adr/0004-sign-in-and-private-enforcement.md)

### A Member asks a question

The Ask module runs a tool-calling loop of at most five steps. The tools are coarse, read-only and scoped to a Person or the Almirah, and each runs as the asking Viewer. Tools do all the arithmetic, and an answer holding a figure no tool gave is not shown. The answer links the records it used. Account numbers, PAN, raw emails and PDFs never leave the server, and People are sent as stand-ins. The whole answer is returned once checked; it is not streamed. [ADR 0006](adr/0006-asking-questions-with-ai.md)

## Background jobs

Every schedule is a fixed interval counted from when the server started, the first run at its first tick: "every 24 hours" is not a set hour of the day. The runner runs one job at a time, so each job stops itself well inside the ten-minute health limit: a Member job (`core.memberJob`) has five minutes a run and, with more to do, runs again behind other queued work, from the next Member. While backups are neither set up nor put off for later, the Gmail and INDmoney jobs import nothing (APP-26).

| Job | When | ADR |
|---|---|---|
| `gmail-fetch-all`: ask each connected inbox for new mail; `gmail-fetch` checks, stores and routes each message, at most 50 messages or five minutes a run, the rest queued | Every 5 minutes | [0005](adr/0005-v1-capture-sources.md), [0013](adr/0013-parsing-alert-emails.md) |
| `hourly-mail`: the Parse fallback for mail no rule read | Every hour | [0013](adr/0013-parsing-alert-emails.md) |
| `categorise`: Payee and Category suggestions from a model | Every hour | [0014](adr/0014-categorising-and-detecting-bills.md) |
| `sender-discovery`: suggest senders to track | Every 24 hours |
| `sender-found-all`, then `sender-found`: which built-in senders each Full Member's inbox has mail from, kept for that Member | Every 24 hours, and when Gmail is connected | [0005](adr/0005-v1-capture-sources.md) | [0005](adr/0005-v1-capture-sources.md) |
| `statements`: read new PDFs as bank, card and CAS statements, as their Owner, at most five Documents per Member a run | Every 5 minutes | [0002](adr/0002-own-finance-engine-agpl.md), [0003](adr/0003-finance-data-model.md) |
| `statement-balances`: balance checks that waited on Review | Every 5 minutes | [0003](adr/0003-finance-data-model.md) |
| `bills-daily`: suggest Bills, start next Cycles, retry upcoming notices | Every 24 hours, as each Member | [0014](adr/0014-categorising-and-detecting-bills.md) |
| `market-prices`: NAVs, share prices and exchange rates from public files, and Tiingo with a key | Every 24 hours | [0005](adr/0005-v1-capture-sources.md) |
| `account-values`: each Account's value for each day, worked out again where a fact changed | Every hour, as each Member | [0003](adr/0003-finance-data-model.md) |
| `indmoney-check-all`, then `indmoney-check`: the INDmoney Cross-check | Every 24 hours, per Member who connected it | [0005](adr/0005-v1-capture-sources.md) |
| `backup-documents`: copy new Documents to every target | Every 5 minutes | [0001](adr/0001-single-container-typescript-sqlite.md) |
| `backup-snapshot`: a database Snapshot to every target | Every 24 hours, and on "Back up now"; continuous streaming not built (OPS-20) | [0001](adr/0001-single-container-typescript-sqlite.md) |
| `backup-check`: check Document hashes against a target, and repair | Every 7 days | [0001](adr/0001-single-container-typescript-sqlite.md) |
| `model-eval`: Ask's eval against a newly chosen model | When a Full Member changes Ask's model | [0006](adr/0006-asking-questions-with-ai.md) |

## Privacy and security

- **Private is enforced by the app, not by encryption.** Whoever runs the server can read its data, and the app says so. A Private record is seen by its Owner and the Owner's Guardians; a Guardian sees everything of the Dependents and Limited Members they look after. [ADR 0004](adr/0004-sign-in-and-private-enforcement.md)
- **Every read goes through `scoped(viewer)`,** and the privacy suite checks every declared table, every route and every role against it. [ADR 0004](adr/0004-sign-in-and-private-enforcement.md), [ADR 0009](adr/0009-areas-and-the-shared-core.md)
- **Gmail:** a Tracked sender's mail, and mail labelled `Almirah/Include`, is read only when Gmail's own Authentication-Results says that sender sent it, and otherwise kept as its From, Subject and Date only; one-time passwords are never kept; every run of nine or more digits in a Capture's fields is cut to its last four; Discovery reads only sender and subject, on a Full Member's inbox, and can be turned off. [ADR 0005](adr/0005-v1-capture-sources.md), [ADR 0013](adr/0013-parsing-alert-emails.md)
- **What a model is sent** is masked: no account numbers, PAN, raw emails or PDFs; People as stand-ins; a Payee that is or may be a person goes to no model. Discovery calls only local models. Every cloud model call counts against the monthly spend cap. [ADR 0006](adr/0006-asking-questions-with-ai.md), [ADR 0014](adr/0014-categorising-and-detecting-bills.md)
- **Secrets are encrypted under a master key** kept in `keys/` on the host, apart from the data, and never returned by the API or logged. A lost key with a database already there is recovered only from a copy or a Snapshot: the server will not make a new one. Host disk encryption covers data at rest. [ADR 0007](adr/0007-secrets-and-encryption-at-rest.md)
- **Logs** hold no secret, token, account number or message body, with one exception by design: with no `SETUP_PASSWORD` set, the generated setup password is printed so the operator can read it (OPS-12).
- **Backups are always encrypted** before they leave the server, with the master key inside. [ADR 0001](adr/0001-single-container-typescript-sqlite.md)
- **First run** is protected by a setup password (set in `.env`, or generated and printed in the logs), a single-use pairing token in a QR code that lasts 5 minutes, and a 30-minute window after the container starts. Nothing depends on where a request appears to come from. [ADR 0004](adr/0004-sign-in-and-private-enforcement.md)
- **The Offline copy** on a device belongs to one server and one Member, and is erased when the session ends; the web keeps it in memory only. [ADR 0007](adr/0007-secrets-and-encryption-at-rest.md)

## The client

One Expo codebase builds the iOS app and the web app. The bottom bar is fixed: Home, Ask, Notifications, Manage. Home shows one summary card for each Area listed in `apps/client/areas/index.ts`. Areas contribute cards, items and screens, and add no navigation of their own. Bill reminders are local notifications the phone schedules; the web shows due Bills while it is open. [ADR 0011](adr/0011-app-shell-and-navigation.md), [ADR 0012](adr/0012-onboarding.md)

## Not in v1

Health and Homelab, and links between Areas; turning Areas on or off (no Areas section in Manage); the planning layer (Goals, FIRE, forecast); SMS capture; broker APIs; a public App Store app; Web Push and any push from the server (Bill reminders are local to the phone); continuous database replication (Litestream); an encrypted relay; app-level database encryption; streaming Ask answers; OpenAI-compatible providers beyond those listed; NSDL CAS and detailed CAMS or KFintech CAS; a Kotak statement rule; biller-notice rules; the loan fields of TXN-4; an Instrument price-history endpoint. What was decided in build and not yet confirmed, and what was never tried against the real thing, is in [`OWNER-DECISIONS.md`](OWNER-DECISIONS.md). The full list of what is out of scope, with reasons, is under "Out of scope" on the wayfinder map, GitHub issue #1.
