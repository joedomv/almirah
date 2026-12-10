---
status: accepted
---

# A shared core that Health can use without migrations

Finance ships first, but Health (lab reports, medications, ABHA/ABDM FHIR records, Dependents' records seen by Guardians) is next. We checked the Finance v1 model against Health and fixed what would otherwise need a migration or a rename later.

## Decision

- **Observation is renamed Capture.** In FHIR, which ABDM records use, an Observation is a lab measurement. A single lab report would otherwise produce two kinds of "Observation", one nested in the other.
- **Visibility works on any record.** The shared filter applies to any record that has an Owner and a Private flag, and each Area picks which records carry them: Finance uses Accounts (Transactions inherit), Health uses each record or Document. Each Area sets its own default. Finance defaults to shared, and the Health map decides Health's default.
- **Document is a core concept:** a file with an Owner, a Private flag, a Source, a content hash and the Captures read from it, used by every Area.
- **Person holds only** a name, a date of birth and their relationship within the family. Area details belong to the Area: PAN to Finance (as a secret), blood group and allergies to Health.
- **When a Dependent gets a login,** they keep their records and ownership. Guardians lose access to their Private records once the person is a Full Member (ADR 0004).
- **Every record has a UUIDv7 that is unique across all tables,** so cross-Area links (a pharmacy Transaction ↔ its prescription, a premium Bill ↔ its policy) can be added after v1 without a migration. Ids made in the same millisecond sort in the order they were made (RFC 9562, 6.2, method 2, "monotonic random": each adds one to the last), so records and jobs made together keep their order (amended 2026-12-10, #41).
- **The shared core owns:** Sources, discovery, Review, Captures, Documents and the visibility filter, all tagged by Area. Health alone owns measurements over time and their units.
