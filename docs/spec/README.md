# The v1 specs

These documents say exactly what the first version of Almirah does. That version is the money Area. What the build decided that the owner has not yet confirmed, and what was never checked against the real thing, is listed in [For the owner: what to confirm, and what to try](../OWNER-DECISIONS.md). Health and the other Areas will get their own specs. New to Almirah? Read [Almirah in plain words](../OVERVIEW.md) first: it explains the whole thing in a few minutes, with no technical background needed.

## What each spec covers

Each spec opens with its purpose in a sentence or two. Read the specs in this order to follow the story from setting up to daily use.

| # | Spec | In plain words |
|---|---|---|
| 1 | [Household and sign-in](household-and-sign-in.md) | Setting up the family's Almirah, who can sign in, what each person can see, and how Private is enforced. |
| 2 | [App shell and onboarding](app-shell-and-onboarding.md) | The four sections of the app, and the steps a new person goes through to get started. |
| 3 | [Sources and capture](sources-and-capture.md) | How bank emails and files get into Almirah, and what it will and won't read. |
| 4 | [Accounts and Transactions](accounts-and-transactions.md) | How emails and statements become one accurate list of what happened in each account, including loans and things valued by hand. |
| 5 | [Categories, Payees and Bills](categories-payees-and-bills.md) | How each payment gets a category, when Almirah asks instead of guessing, and how bills and reminders work. |
| 6 | [Holdings and net worth](holdings-and-net-worth.md) | Investments, what everything is worth, the net worth figure and its history, and the cross-check against INDmoney. |
| 7 | [Ask](ask.md) | Asking questions in plain words, what the AI is and isn't shown, and how its answers are kept honest. |
| 8 | [Backups and operations](backups-and-operations.md) | Running Almirah at home, keeping backups, and recovering if the computer is lost. |

## How to read a spec

Every spec has the same parts, in the same order:

- **Purpose** and **scope:** what it is for, and what it leaves to other specs. Reading these two is enough to understand the feature.
- **Requirements:** the rules, one per line, each with an id such as `TXN-10`.
- **Data** and **API:** for the people building it.
- **Screens:** what appears in the app.
- **Acceptance:** how we will check it works.
- **Open questions:** what is still undecided.

A line marked is a detail first written in the spec, not in an earlier decision. It is a proposal until the owner has reviewed that spec.

## For builders

| Spec | Requirements | Status |
|---|---|---|
| Household and sign-in | HH-1 to HH-32 | approved 2026-12-09 |
| Sources and capture | CAP-1 to CAP-33 | approved 2026-12-09 |
| Accounts and Transactions | TXN-1 to TXN-39 | approved 2026-12-09 |
| Categories, Payees and Bills | CAT-1 to CAT-29 | approved 2026-12-09 |
| Holdings and net worth | HLD-1 to HLD-34 | approved 2026-12-09 |
| Ask | ASK-1 to ASK-27 | approved 2026-12-09 |
| App shell and onboarding | APP-1 to APP-32 | approved 2026-12-09 |
| Backups and operations | OPS-1 to OPS-40 | approved 2026-12-09 |

A spec decides nothing that an ADR already decided: it links to the ADR and adds the detail needed to build. The reasons behind each decision are in [`docs/adr/`](../adr/), and the way the parts fit together is in [`ARCHITECTURE.md`](../ARCHITECTURE.md).

### Suggested build order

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
