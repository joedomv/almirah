---
status: accepted
---

# Almirah owns its Finance engine, licensed AGPL-3.0

Almirah builds its own Finance data model and logic instead of forking or feeding Firefly III, Actual, Ghostfolio or Sure. Each of those puts ownership in the wrong place: per user, per budget file, or per family with only login users as owners. None fits an Owner that is a Person or the Almirah itself, with Dependents and Guardian visibility. Aggregators such as INDmoney are Sources that feed the engine, not engines themselves.

## Decision

- **No adapters to other finance tools in v1.** The household doesn't use them. Export is a plain, documented file format (JSON/CSV with ReBIT-style field names), not live sync.
- **Reuse:**
  - Port casparser (CAS PDFs) and bank-email-parser (alert emails) to TypeScript. Both are MIT. (Amended 2026-12-12: neither was ported. A CAS is read by Almirah's own CDSL reader, on pdf.js through `unpdf`, not a casparser or PDFium port; alerts by Almirah's own rules, with bank-email-parser kept as a reference for wording, no code copied.)
  - Copy the shape of Sure's owner + shares + "include in household totals" design, extended with Almirah-as-Owner, Dependents and Guardians.
  - Use ReBIT field names and enums for finance, and ABDM FHIR for Health later.
  - Use Actual's dedup rule: an import id first, otherwise a fuzzy match on amount, date and payee.
- **License: AGPL-3.0.** Anyone who runs a modified Almirah as a service must publish their changes. It also lets us reuse code, not just ideas, from the AGPL tools (Firefly III, Ghostfolio, Sure, PennyWise).

## Considered Options

- **MIT:** rejected. It allows closed hosted forks, and would limit us to ideas only from the AGPL prior art.
- **Two-way sync adapters:** rejected for v1. Syncing with tools that model ownership differently is where data gets mangled.
