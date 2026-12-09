# Almirah

A self-hosted app a family uses to keep track of its health and wealth together. v1 is the Finance Area.

**State:** the design is decided and recorded; the walking skeleton exists (a server, a web page, CI), and no feature is built yet. The target layout is in ADR 0009. `pnpm check` runs what CI runs.

Start with `docs/ARCHITECTURE.md`: the parts, how they connect, and how data moves.

`docs/spec/` says exactly what each feature does: numbered requirements, tables, endpoints and acceptance checks. Build to the spec, cite requirement ids (`TXN-10`) in commits and tests, and change the spec in the same change when behaviour changes.

## Language

`GLOSSARY.md` is the vocabulary. Use its terms exactly, in code, UI text, commits and docs. When you introduce a concept, add it to the glossary in the same change.

## Decisions

Every decision is an ADR in `docs/adr/`. Read the ones your task touches before you design or write anything:

| Your task touches | Read |
|---|---|
| Where code goes, adding an Area, module boundaries | 0009 |
| Tables, records, money, merging Captures | 0003, 0008 |
| Reading data, sign-in, anything a Member sees | 0004 |
| Gmail, Sources, uploads, INDmoney | 0005 |
| Parsing emails, rules, the hourly LLM job | 0013 |
| Categories, Payees, Bills | 0014 |
| AI questions, tools, model settings | 0006 |
| Tokens, passwords, keys, encryption | 0007 |
| Server stack, database, jobs, backups | 0001 |
| Docker, install, remote access, iOS builds | 0010 |
| Screens, navigation, onboarding | 0011, 0012 |
| Licence, reusing other projects' code | 0002 |

To change a decision, amend its ADR in the same change. Record a new hard-to-reverse decision as the next numbered ADR. `research/` holds the evidence behind them.

## Rules

- **This repo is public, and the data is a family's money and health.** Every fixture, example, test and log line uses made-up values. Real emails, statements, amounts, names, account numbers and tokens stay on the owner's machines.
- **Every read goes through `scoped(viewer)`.** Routes, jobs that serve data, and AI tools get data only that way (ADR 0004, 0009).
- **TypeScript everywhere.** Port what you need from other languages.
- **Each parsing rule ships with a made-up fixture** that keeps the real wording (ADR 0013).
- **Numbers in AI answers come from tools,** computed in code (ADR 0006).

## Planning

Open questions live on the wayfinder map, GitHub issue #1, and its sub-issues. Throwaway work lives on `prototype/*` and `task/*` branches and is never merged.
