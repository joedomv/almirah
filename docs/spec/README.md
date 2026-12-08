# v1 specs

One spec per feature. A spec says exactly what the feature does and how we know it is done. It decides nothing that an ADR already decided: it links to the ADR and adds the detail needed to build.

Every spec has the same parts:

- **Purpose** and **scope**.
- **Requirements**, numbered (`CAP-1`), each one testable.
- **Data** and **API**: the tables and endpoints the feature owns.
- **Screens**.
- **Acceptance**: the checks that must pass before the feature is called done.
- **Open questions**.

A line marked **(new)** is detail first written in the spec. It is a proposal until the owner has reviewed that spec.

| Spec | Requirements | Status |
|---|---|---|
| [Household and sign-in](household-and-sign-in.md) | HH-1 to HH-32 | draft, for review |
| [Sources and capture](sources-and-capture.md) | CAP-1 to CAP-33 | reviewed 2026-12-07 |
| [Accounts and Transactions](accounts-and-transactions.md) | TXN-1 to TXN-39 | draft, for review |
| [Categories, Payees and Bills](categories-payees-and-bills.md) | CAT-1 to CAT-29 | draft, for review |
| [Holdings and net worth](holdings-and-net-worth.md) | HLD-1 to HLD-34 | draft, for review |
| [Ask](ask.md) | ASK-1 to ASK-27 | draft, for review |
| [App shell and onboarding](app-shell-and-onboarding.md) | APP-1 to APP-32 | draft, for review |
| [Backups and operations](backups-and-operations.md) | OPS-1 to OPS-40 | draft, for review |

## Suggested build order

Each step leaves something that runs.

1. **Backups and operations**, the installing, secrets, jobs and CI parts: an empty server that starts, migrates and passes CI.
2. **Household and sign-in:** first run, Members, and the visibility layer with its privacy suite.
3. **App shell:** the four-item bar, an empty Home, Manage.
4. **Sources and capture:** Gmail, rules for the first bank, Captures.
5. **Accounts and Transactions:** proposed Accounts, merging, Transfers, statements.
6. **Categories, Payees and Bills.**
7. **Backups and operations**, the backup and restore parts, before real data is trusted to it.
8. **Onboarding.**
9. **Holdings and net worth.**
10. **Ask.**
