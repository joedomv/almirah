---
status: accepted
---

# Areas are compiled-in users of a deep core, not plugins

Finance ships first; Health and Homelab follow. With one Area there is nothing to vary across an "Area plugin" interface, so we don't design one. We make the core's modules deep and let an Area be code that uses them. Health, the second user, proves the seam.

## Decision

- **An Area is a folder** (`apps/server/src/areas/<name>`, `apps/client/areas/<name>`) with one `register(core)` function, compiled in. No runtime plugins and no third-party Areas in v1. Turning Areas on or off per Almirah comes after v1.
- **Dependency rule:** the core never imports an Area, and Areas never import each other. Only the composition root lists the Areas: `main.ts`, and `app.ts` beside it, which mounts each Area's routes so their types reach the client (amended 2026-12-09). A dependency-cruiser rule enforces this in CI.
- **The core's modules,** each with a small interface: People, Visibility, Sources and Captures (including discovery, Tracked senders and Review), Documents, Jobs, Ask, Secrets, DB.
- **An Area is given no database** (added 2026-12-09). `register(core)` receives a way to declare tables and a middleware that puts `scoped(viewer)` on each request, and the same import rule stops an Area importing the database module. An Area's migrations live in its `schema/` folder and share one number sequence with the core's.
- **Visibility by declaration.** An Area registering a table declares either "has Owner + Private" or "inherits from <table>". Undeclared tables can't be read through `scoped(viewer)`, and the core's privacy test suite runs against every declared table automatically.
- **Captures route by kind.** Every Tracked sender and upload type belongs to an Area and carries a kind (`finance.alert.hdfc`, `finance.cas.cdsl`). The Area registers its parsing rules and one handler; the core runs the rules on each message, and hands each Capture a rule read, with its kind, to the handler of the Area the kind names, in the transaction that stores the Capture (amended 2026-12-10, #41). Unknown kinds go to Review.
- **The client side of an Area:** its screens, home-screen cards and Review item views. Navigation is built from the registered Areas. (Amended 2026-12-12, as built: the client has no `register` call. `apps/client/areas/index.ts` lists the compiled-in Areas, and Home shows each one's card from it; an Area's screens, Notifications items and Review views are its own components, which the thin route files under `apps/client/app/` import. The bar is fixed and names no Area (ADR 0011). The import rule keeps `core/` from importing any Area.)
- **Cross-Area links** (a premium Bill ↔ an insurance Policy, a pharmacy Transaction ↔ a prescription) are a core `Link` table joining two UUIDv7 IDs with a kind. Each Area registers a summary card per record type, and the core renders linked records from any Area. A link is visible only when the Viewer may see both records. Links are made by Members, or suggested by the core when both sides share a Tracked sender. **Built when Health arrives**, not in v1.
- **Repo layout:** a pnpm workspace with `apps/server` and `apps/client` (Expo, named `client` because Expo Router owns the `app/` folder inside it). Types flow through Hono's RPC client, with no shared package until something needs one.

```text
apps/server/src/
├── core/        people, visibility, sources, documents, jobs, ask, secrets, db
├── areas/finance/
│   ├── register.ts
│   ├── schema/      tables + migrations, with visibility declarations
│   ├── parsers/     HDFC, ICICI, IDFC, Kotak; CAS; statements
│   ├── captures/    the handler Captures are routed to, by kind
│   ├── model/       Accounts, merge, Transfers, Bills, Holdings, net worth
│   ├── tools/       Ask tools
│   └── routes.ts
├── setup/       server-rendered /setup
└── main.ts      composition root
apps/client/
├── app/         Expo Router routes, kept thin
├── core/        sign-in, API client, home shell, Review, Documents, Ask
└── areas/finance/   screens, home cards, Review item views
```

As built (amended 2026-12-12): the server's core also has `ai`, `backups`, `onboarding`, `review` and `status`, and `eval/` holds Ask's eval; Finance's folder is flat files (`register.ts`, routes, Bills, merging, Ask tools and the rest) beside `schema/`, `parsers/` (alert rules), `statements/` (bank, card and CAS statement readers) and `prices/`. The client is:

```text
apps/client/
├── app/         Expo Router routes, kept thin: each imports its screen
├── core/        api, ui, device; shell/ (bar, Home, session, scope chips), sign-in/, manage/, review/, ask/
└── areas/
    ├── index.ts     the compiled-in Areas, whose cards Home shows
    └── finance/     screens, the Home card, Review item views, Bill reminders
```

## Considered Options

- **A formal Area plugin interface now:** rejected. One adapter is a hypothetical seam.
- **Runtime-loaded plugins:** rejected for v1. Compiled-in Areas keep types, migrations and the privacy suite in one build.
- **`apps/app` for the client:** rejected. It clashes with Expo Router's `app/` directory.
