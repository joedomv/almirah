---
status: accepted
---

# Onboarding: a skippable checklist, backups first, privacy before data

After first run (ADR 0004), a Member has to connect Sources before the Almirah is useful. Two things must not go wrong on the way: data arriving with no backup, and one Member's Accounts becoming visible to another before their Owner has chosen what to share.

## Decision

- **A "Get started" card on Home,** not a forced wizard. Steps can be done in any order or skipped.
- **Backups are the one forced step.** Before any Source is connected or any Document uploaded (an upload is a Source too), the first Member picks a backup target and confirms they saved the backup password. "Later" leaves a warning on Home until it's done.
- **Steps, in suggested order:** backups; invite the other Member; add Dependents and their Guardians; connect Gmail; confirm Tracked senders; confirm Accounts; PDF passwords (asked only when a protected PDF is found); backfill in the background; connect INDmoney for Cross-check (optional). An invited Member gets the list from "connect Gmail" onwards.
- **Accounts are proposed, not typed.** Almirah proposes them from the identifiers in the Member's emails. Manual "Add account" covers EPF, PPF, cash and the like.
- **Privacy before data.** A proposed Account is visible only to the Member whose inbox it came from, until that Member confirms its Owner and Private setting.
- **Missing alerts:** each Account shows the date of its last alert email, and warns when it has statement rows but no alerts for 30 days. Almirah can't check the bank's records directly.
- **Empty Home:** the "Get started" card and a Finance card saying "Connect Gmail to begin". No sample data.
