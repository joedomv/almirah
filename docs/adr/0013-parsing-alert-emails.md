---
status: accepted
---

# Parsing alert emails: rules first, and an LLM only on a schedule for what rules miss

A prototype ran three candidates on fixtures modelled on 13 real alert emails from HDFC, ICICI and IDFC. Rules got every format they were written for and returned nothing, never a wrong answer, for formats they weren't. An LLM (Haiku, no examples) got every unseen format, including an unknown bank, at about $0.0001 an email. So rules give exactness and speed, and the LLM gives coverage.

## Decision

- **On arrival:** each email from a Tracked sender runs through the rules: one anchored pattern per sender and email type. A match becomes a Capture immediately, with no LLM.
- **We write our own rules** for the v1 banks (HDFC, ICICI, IDFC, Kotak) instead of porting bank-email-parser. The prototype covered 12 formats in 13 short rules. bank-email-parser (MIT) stays a reference for older wordings.
- **Every rule ships with a made-up fixture** that keeps the real wording. No real email is ever committed.
- **Who sent it** (added 2026-12-11, #58 review): a From header can be forged. A Tracked sender's email, or one labelled Include, is read by a rule, the hourly job or a statement reader only when Gmail's own, topmost Authentication-Results header shows DMARC passing for the From domain, or DKIM passing for the From domain or a parent of it (never a child: a subdomain may be a tenant, final review); otherwise it raises one Review item for the inbox's Member and nothing reads it. The check is made once, in Sources, for every rule. The rules then run before any attachment is fetched, and a rule may refuse its emails' attachments.
- **Not only bank alerts** (added 2026-12-11, #58): INDmoney's US stock emails are rules too, with fields of their own, routed to investment Transactions rather than an Account's Transactions; Finance registers them as a second set beside the alerts. Where only an email's labels were seen, a rule anchors its table and allows bounded text around it, never a forwarded or quoted copy, until a whole real email checks it.
- **An hourly job handles what no rule matched,** in this order:
  1. **Lookup table.** A known sender and subject gets its remembered verdict: read it, or ignore it.
  2. **Keyword and domain check** in plain code.
  3. **LLM, once per new subject** that passes step 2. It sees only From and Subject, and its verdict goes into the table.
  4. **LLM extraction from the body,** only for emails whose verdict is "read it".
- **The subject only gates.** Banks reuse one subject for different things, so the body decides what an email is.
- **An LLM result is trusted only if it passes checks in code:** the amount and the account's last four digits appear verbatim in the email, the account is known, and the date is within three days of the email's date. Otherwise it goes to Review.
- **Not every email is a Transaction.** An "upcoming payment" notice updates a Bill Cycle. OTP mails are ignored, matched on the body, because a real card alert is titled "…without OTP".
- **Members can see and undo verdicts** in Manage → Sources. The `Almirah/Include` label overrides an "ignored" verdict. A format the LLM keeps handling is flagged "needs a rule".
- Sender discovery (ADR 0005) shares this job's keyword check and model path, but is its own daily job with its own model setting, Discovery (ADR 0006, ASK-20), and it asks that model only when it is local: it reads personal mail, unlike this job, which reads Tracked senders' mail. (Amended in #46: it was to run inside this job.)

## Considered Options

- **LLM inline on every unmatched email:** rejected. The scheduled job batches the work, caps cost, and keeps marketing mail away from body extraction.
- **A trained classifier for subjects:** not in v1. A new Almirah has no labelled data, and bank subjects are templated, so a table does the job. Worth revisiting for free-form senders (merchants, billers, labs) once the table and Review corrections have built up labels.
- **LLM only:** rejected. It is cheap enough, but rules are exact and instant for known formats.

## Consequences

- A transaction in a format with no rule appears within the hour, not within seconds.
- Two emails can describe one payment (HDFC sends a card alert and an e-mandate alert), so merging (ADR 0003) must work within one Source too.
- Some alerts name no account (IDFC's "your beneficiary has received"). Those go to Review.

Not tested by the prototype: statements and CAS PDFs, HTML bodies, and the subject-first step. The prototype is on the unmerged `prototype/alert-parsing` branch.
