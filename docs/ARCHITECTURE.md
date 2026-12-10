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
    DB[(SQLite)]
    Docs[(Documents folder)]
    Keys["keys/master.key"]
  end
  iOS & Web -- HTTPS over Tailscale --> Hono
  Hono --> Core --> DB & Docs
  Fin -- registers with --> Core
  Core -- reads --> Keys
  Core -- Gmail API --> Gmail[Each Member's Gmail]
  Core -- per-job model --> LLM[Cloud or local LLM]
  Fin -- daily files --> Market[AMFI · NSE/BSE · NPS · Tiingo · RBI]
  Fin -- MCP, optional --> IND[INDmoney]
  DB & Docs -- encrypted, rclone --> Backup[Backup targets]
```

- **One container** on any Linux box holds everything: the server, the web app's files and the background jobs. There is no second service and no cloud dependency. [ADR 0001](adr/0001-single-container-typescript-sqlite.md), [ADR 0010](adr/0010-packaging-and-remote-access.md)
- **One server holds one Almirah.** The server is the source of truth, and the apps keep a read-only Offline copy of what they last loaded ([ADR 0007](adr/0007-secrets-and-encryption-at-rest.md)): no second data model and no queue of writes.
- **Remote access is outside the app.** Tailscale (or Headscale) provides the network and HTTPS.

## Stack

| Layer | Choice | ADR |
|---|---|---|
| Server | TypeScript on Node 24, Hono | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Database | SQLite, accessed through Kysely, hand-written migrations | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Background jobs | A jobs table of our own in SQLite (`core/jobs`) | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Client | Expo (React Native + web), typed through Hono's RPC client | [0009](adr/0009-areas-and-the-shared-core.md) |
| Sign-in | better-auth: password, optional passkey and TOTP | [0004](adr/0004-sign-in-and-private-enforcement.md) |
| AI | Vercel AI SDK, a model per job, cloud or local | [0006](adr/0006-asking-questions-with-ai.md) |
| Backups | rclone (encrypted, many targets); Litestream not built (OPS-20) | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Licence | AGPL-3.0 | [0002](adr/0002-own-finance-engine-agpl.md) |

## Inside the server

The server is a **core** of deep modules, plus **Areas** that use them. An Area is a compiled-in folder with one `register(core)` function. The core never imports an Area, and Areas never import each other. [ADR 0009](adr/0009-areas-and-the-shared-core.md)

```text
apps/server/src/
├── core/            shared by every Area
├── areas/finance/   the only Area in v1
├── setup/           the server-rendered first-run page
└── main.ts          composition root: the one place that lists the Areas
apps/client/
├── app/             routes
├── core/            sign-in, home shell, Notifications, Manage, Ask
└── areas/finance/   Finance screens, its home card, its Review item views
```

| Core module | Owns | ADR |
|---|---|---|
| People | Persons, Full and Limited Members, Dependents, Guardians, sessions, invites | [0004](adr/0004-sign-in-and-private-enforcement.md) |
| Visibility | `scoped(viewer)`, the only way to read data; the privacy test suite | [0004](adr/0004-sign-in-and-private-enforcement.md), [0009](adr/0009-areas-and-the-shared-core.md) |
| Sources | Gmail, uploads, Tracked senders, discovery, Captures, Review | [0005](adr/0005-v1-capture-sources.md), [0013](adr/0013-parsing-alert-emails.md) |
| Documents | Files stored by content hash, replicated to backup targets | [0001](adr/0001-single-container-typescript-sqlite.md), [0008](adr/0008-shared-core-ready-for-health.md) |
| Jobs | The queue and schedules | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Ask | The AI tool registry, model-per-job routing, step and spend caps | [0006](adr/0006-asking-questions-with-ai.md) |
| Secrets | The master key and encrypted fields | [0007](adr/0007-secrets-and-encryption-at-rest.md) |

**What the Finance Area adds:** its tables, its parsers and one handler per Capture kind, its model (merging, Transfers, Bills, Holdings, net worth), its Ask tools, its routes and its screens.

## The data model

```mermaid
erDiagram
  ALMIRAH ||--o{ PERSON : has
  PERSON ||--o{ ACCOUNT : owns
  ALMIRAH ||--o{ ACCOUNT : "owns (joint)"
  ACCOUNT ||--o{ TRANSACTION : holds
  ACCOUNT ||--o{ HOLDING : holds
  ACCOUNT ||--o{ BALANCE_SNAPSHOT : has
  CAPTURE }o--|| TRANSACTION : "merges into"
  DOCUMENT ||--o{ CAPTURE : yields
  TRANSACTION }o--o| PAYEE : to
  TRANSACTION }o--o| CATEGORY : in
  TRANSACTION }o--o| PERSON : "spent by"
  BILL ||--o{ CYCLE : has
  CYCLE |o--o| TRANSACTION : "paid by"
  HOLDING }o--|| INSTRUMENT : of
```

- **Captures merge into Transactions.** Every raw item from a Source is kept. The statement wins over alerts, and a Member's edits are never overwritten. [ADR 0003](adr/0003-finance-data-model.md)
- **Visibility sits on the Account.** Owner and Private are set there, and Transactions inherit them. Spender is separate from Owner. [ADR 0003](adr/0003-finance-data-model.md)
- **The core is ready for Health.** Any record with an Owner and a Private flag works with the visibility filter, Documents are shared, and every record has a UUIDv7. [ADR 0008](adr/0008-shared-core-ready-for-health.md)
- **Money** is stored in minor units with a currency code: INR and USD in v1. [ADR 0003](adr/0003-finance-data-model.md)

## How data moves

### An email becomes a Transaction

```mermaid
sequenceDiagram
  participant G as Gmail
  participant S as Sources (core)
  participant F as Finance Area
  participant J as Hourly job
  participant M as Member
  S->>G: search Tracked senders for new mail
  G-->>S: matching messages
  S->>F: Capture, routed by kind
  alt a rule matches
    F->>F: parse, merge into a Transaction
  else no rule matches
    S->>J: leave for the hourly job
    J->>J: subject table, keyword check, LLM once per new subject
    J->>F: LLM extraction, checked in code
  end
  F->>M: doubtful cases go to Review
  S->>G: label Almirah/Processed or Almirah/Failed
```

Rules run on arrival and are exact. The LLM only ever runs in the hourly job, and its results count only after checks in code. [ADR 0005](adr/0005-v1-capture-sources.md), [ADR 0013](adr/0013-parsing-alert-emails.md), [ADR 0014](adr/0014-categorising-and-detecting-bills.md)

### A Member reads data

Every request carries a session, which identifies the **Viewer**. Every query is built with `scoped(viewer)`, which applies the role, Owner, Private and Guardian rules. A Limited Member sees only the records they own. Routes and AI tools never get the raw database. Totals are computed per Viewer, and one that leaves something out is labelled "As visible to you". [ADR 0004](adr/0004-sign-in-and-private-enforcement.md)

### A Member asks a question

The Ask module runs a tool-calling loop of at most five steps. The tools are coarse, read-only and scoped to a Person or the Almirah, and each runs as the asking Viewer. Tools do all the arithmetic. The answer cites the records it used. Account numbers, PAN, raw emails and PDFs never leave the server. [ADR 0006](adr/0006-asking-questions-with-ai.md)

## Background jobs

| Job | When | ADR |
|---|---|---|
| Fetch new mail from Tracked senders, run rules | Every few minutes (the interval is not fixed by an ADR) | [0005](adr/0005-v1-capture-sources.md), [0013](adr/0013-parsing-alert-emails.md) |
| Subject triage, LLM extraction, Payee and Category suggestions | Hourly | [0013](adr/0013-parsing-alert-emails.md), [0014](adr/0014-categorising-and-detecting-bills.md) |
| Discover new senders | Daily | [0005](adr/0005-v1-capture-sources.md) |
| Fetch NAVs, prices and the USD/INR rate | Daily | [0005](adr/0005-v1-capture-sources.md) |
| INDmoney Cross-check | Daily, per Member who connected it | [0005](adr/0005-v1-capture-sources.md) |
| Copy each new Document to every backup target | Within minutes of arrival | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Database snapshot to every backup target | Nightly; continuous streaming not built (OPS-20) | [0001](adr/0001-single-container-typescript-sqlite.md) |
| Check Document hashes against a backup target | Weekly | [0001](adr/0001-single-container-typescript-sqlite.md) |

## Privacy and security

- **Private is enforced by the app, not by encryption.** Whoever runs the server can read its data, and the app says so. [ADR 0004](adr/0004-sign-in-and-private-enforcement.md)
- **Secrets are encrypted under a master key** kept in `keys/` on the host, apart from the data. Host disk encryption covers data at rest. [ADR 0007](adr/0007-secrets-and-encryption-at-rest.md)
- **Backups are always encrypted** before they leave the server. [ADR 0001](adr/0001-single-container-typescript-sqlite.md)
- **First run** is protected by a setup password (set in `.env`, or printed in the logs), a single-use pairing token that lasts 5 minutes, and a 30-minute window. Nothing depends on where a request appears to come from. [ADR 0004](adr/0004-sign-in-and-private-enforcement.md)

## The client

One Expo codebase builds the iOS app and the web app. The bottom bar is fixed: Home, Ask, Notifications, Manage. Home shows one summary card per Area. Areas contribute cards, items and screens, and add no navigation of their own. [ADR 0011](adr/0011-app-shell-and-navigation.md), [ADR 0012](adr/0012-onboarding.md)

## Not in v1

Health and Homelab, the planning layer (Goals, FIRE, forecast), SMS capture, broker APIs, a public App Store app, push notifications, an encrypted relay, and app-level database encryption. The full list, with reasons, is under "Out of scope" on the wayfinder map, GitHub issue #1.
