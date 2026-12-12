---
status: accepted
---

# Asking questions: coarse Viewer-scoped tools, deterministic maths, a model per job

Members ask questions about the family's money in plain language. The AI must never leak another Member's Private records, never invent numbers, and run on whichever mix of cloud and local models the self-hoster chooses. v1 answers lookups and explanations. "Should I" and "what if" questions wait for a planning layer after v1.

## Decision

- **Tools:** a few coarse, read-only tools that return aggregates first:
  - `accounts`, `spending_summary`, `list_transactions`, `net_worth`, `holdings`, `bills`;
  - two explanation tools: `spending_anomalies` (each Category against its 6-month median, naming the Payees driving it) and `explain_card_cycle` (one card statement cycle against the average cycle).

  The AI can't change data in v1.
- **Scope:** every tool takes a scope of one or more Persons, or the whole Almirah.
  - Spending tools apply the scope to Spender. Balance, net-worth and holdings tools apply it to Owner, and Almirah-owned Accounts appear only in the Almirah scope.
  - Every call runs as the asking Member's Viewer through the shared data-access layer (ADR 0004).
  - An Almirah-scope total that excludes hidden records is labelled "as visible to you".
- **Tools do the maths.** Totals, XIRR and ratios are computed in code. Each result declares its figures by kind (amounts with sign and currency, written by the server as the Member reads them; counts; percentages a tool computed; dates), and an answer is shown only if every figure in it is a declared one of its kind. Digits in names authorise nothing, and numbers with scale words or in words are never shown (amended in #60 after review).
- **Citations:** answers link to the Transactions, Accounts and Bills they used, and a "how I got this" panel shows the tool calls.
- **What leaves the server:**
  - **Sent:** the question, plus tool results with identifiers masked ("ICICI ••12").
  - **Never sent:** account or card numbers, PAN, raw emails, PDFs, PDF passwords.

  Each Member can turn AI off.
- **Chat history:** Private to its Member, who can delete it from the live database; backup Snapshots made before keep it until they age out (amended in #60).
- **A model per job.** Each job (Ask, Discovery, Parse fallback, later Health and insights) has its own `provider:model` setting, and cloud and local models can be mixed.
  - A job can be marked local-only. Falling back from local to cloud is opt-in per job.
  - Changing a job's model first runs that job's eval against a synthetic Almirah. Only Ask has an eval so far, so a model chosen for another job takes effect at once. Each changed model is tried alone, within its own allowance and time (amended in #62).
  - There's a cap of 5 tool steps per question, and a monthly cloud spend cap with a warning at 80%. Spend is an estimate: each call's reported usage at a dated price table kept in the repo. A call's worst case is stored before it is sent and stays counted unless the call surely cost nothing; a model the table does not list is used only once a Full Member says to count it at the dearest rate. Full Members see spend in whole dollars to the end of yesterday, so it never tells when anyone asked; the cap counts exactly (amended in #62, after review).
  - Local-only is checked before every attempt to reach a model, with the setting as it stands then and the prompt's own need to stay local; Discovery is local or nothing there, and a Model trial obeys Ask's real setting (amended in #62, after review).
  - Defaults: Sonnet 5.5 for Ask, Haiku 5.5 for Discovery and the Parse fallback.
- **Where you ask:** one Ask screen on iOS and web, plus an "Ask about this" button on an Account, a Transaction, a Bill and a Holding (amended 2026-12-12: those four are the records it is on in v1).

## Consequences

- **Groundwork for planning:** loan Accounts carry optional interest rate, tenure and EMI fields; the built-in Categories include income; every Holding has an asset class.
- **Advice tone:** in v1, a question asking what to do gets a description of what the data shows and an explicit "can't recommend"; one that plainly asks for a forecast, a FIRE or retirement target, "should I" or a choice of fund gets a fixed "not answered yet" before any model is asked, and an answer that puts a figure in the future is not shown (amended in #61 after review). Planning answers after v1 carry a "not investment advice" line.
- **After v1:** the planning layer (Goals, FIRE, forecast, loan prepayment, risk profile, fund comparison), built as calculator tools. The owner's own questions are its first eval set.
