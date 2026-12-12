---
status: accepted
---

# Categorising Transactions and detecting Bills: remembered answers, then code, then the LLM, and ask when only a Member can know

Categories and Bills make the data useful, but a wrong guess is worse than a blank, and a Review queue that floods gets ignored. The order mirrors alert parsing (ADR 0013): what the Almirah has already learned first, plain code second, the hourly LLM job last.

## Decision

- **Payee names** are cleaned by, in order: the Almirah's alias table (raw text → Payee); code that strips noise (city codes, trailing digits, "PVT LTD", gateway prefixes); the LLM for a raw name seen for the first time, whose answer goes into the alias table.
- **Payees are kept apart by privacy** (amended in #50, owner to confirm): a Private Account's Transactions use Payees owned by that Account's Owner and Private; all others use the Almirah's shared Payees. Aliases, rules, the LLM's answers and merges never cross sides, so a Private payment's raw name or rule never shows on the shared side. The built-in merchant list serves both.
- **What the LLM is sent** (amended in #50): the raw name alone, masked, with no numbers, and the Category list. A name that could be a person's, plain words with no business evidence, goes only to a local model, and otherwise waits uncategorised; a person's goes nowhere. (Amended 2026-12-12, as built in #51: only a business Payee's raw name is ever sent. A person's, or a Payee not known to be a business, goes to no model, a local one included, and waits for the Spender's answer (CAT-12, CAT-13); a business named in plain words, as a card's merchant may be, goes only to a local model (CAT-2).) The LLM may name an existing Payee exactly or name the new one, and suggest a Category on the list for a new Payee only.
- **A Category** comes from, in order: the Payee's rule set by a Member; a built-in list of common Indian merchants; signals in code (salary by narration; Transfers have no Category); an LLM suggestion for a new Payee.
- **LLM suggestions are applied at once and marked "suggested".** One tap corrects one. The correction becomes the Payee's rule and re-categorises that Payee's past Transactions. Only suggested Categories on large amounts go to Review.
- **Payments to people are never guessed.** They sit under "Uncategorised › People", and the Almirah asks the Spender in Notifications what the payment was for. The answer is one tap, with a choice of "always for this person" or "just this payment". Questions are grouped, and small payments are not asked about. (Built in #51: a name that may be a person's, unknown, is asked about too; one question a person while it is open, a day's questions one Review item, held for the Spender alone; the answer is a Member's Category on exactly the payments the app showed, and "always" the Payee's rule on its side. Only payments of the last 90 days are asked about. A person's or an unknown name reaches no model, a local one included. No Category is ever written on a Transfer's leg, whoever can see the Transfer.)
- **Bills are detected from two signals,** neither needing an LLM:
  - explicit: standing-instruction, e-mandate, NACH and biller emails carry the payee, amount, due date and an instruction id;
  - inferred: the same Payee three or more times at a steady interval with similar amounts.

  Both make a suggestion a Member confirms (ADR 0003).
- **A payment matches a Bill Cycle** by Payee or instruction id, date near the due date, and amount near the expected one (exact for fixed Bills such as EMIs). Unmatched Cycles become due, then overdue, and can be linked by hand.
- **A Bill is seen as its Account is** (amended in #52): it is about one Account, the one it is paid from or the card or loan it pays, and its suggestion, Cycles and reminders follow that Account's Owner and Private. A payment marks a Cycle paid only when everyone who can see the Bill can see every leg of it (both Accounts of a Transfer), and, for a payment that is no Transfer, only when nobody else sees it either (amended in #51), in matching, a Member's link and Review alike; otherwise the Cycle stays as it is, for everyone. So when a leg some who see the Bill cannot see joins a payment that already paid a Cycle (a Private debit paired with the card's visible credit), the Cycle stays paid by what everyone saw, and is not opened (amended in #49). When an Account's Owner or Private changes, what no longer meets this opens again; a Member's "paid" with no payment stays. A match the evidence cannot settle (two Cycles fit) waits in Review; a Member's choice on a Cycle is never changed by code.
- **SIPs and card-bill payments are Transfers,** recognised in code from known counterparties and by pairing the two sides (same amount, within three days).
- **The Category list** is built in, two levels, India-tuned and editable. It is written at build time with the owner reviewing it.

## Starting thresholds

All untested, to be tuned on real data: Review above ₹10,000 for a suggested Category; no question for payments to people under ₹200; inferred Bills need 3 repeats, monthly ±4 days, amounts within 20%; Cycle matching within ±5 days and 20%.

## Consequences

- In v1 the question about a payment to a person appears in the Notifications tab, not as an instant ping, because v1 has no push service (ADR 0010).
