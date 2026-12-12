# Spec: Ask

**Status:** approved by the owner on 2026-12-09. Decisions come from [ADR 0006](../adr/0006-asking-questions-with-ai.md) and [ADR 0004](../adr/0004-sign-in-and-private-enforcement.md).

## Purpose

Let a Member ask about the family's money in plain language and get an answer whose numbers are right, that shows where they came from, and that never reveals another Member's Private records.

## Scope

- **In:** the Ask screen, the tools, scope, what is sent to a model, citations, chat history, the model setting for each job, caps, the eval.
- **Out:** the hourly job's use of models (see *Sources and capture* and *Categories, Payees and Bills*), planning questions ("should I", "what if"), which come after v1.

## Requirements

### Asking

- **ASK-1** A Member types a question on the Ask screen and receives an answer in text.
- **ASK-2** "Ask about this" on an Account, Transaction, Bill or Holding opens Ask with that record given to the model as context. (Built as, #60: on an Account and on each Transaction; Bills and Holdings when they exist. The record is read as the Viewer, described in code, and linked; its numbers count as a tool result's for ASK-11.)
- **ASK-3** The model answers by calling tools, for at most five steps. If it has no answer by then, it says so. It never answers from memory of earlier chats' data. (Built as, #60: a step is one model request, and the five are counted across the job's model and its fallback together; one step may run at most five tool calls; a whole question has 90 seconds. After that the server, not the model, says it could not answer. A question is sent with the last ten turns of its own conversation only, within a size limit, and never a turn whose records the Member no longer sees. A Member has one question in flight at a time (a second is refused) and at most 100 a day.)
- **ASK-4** In v1 the model cannot change anything. Every tool is read-only.

### Tools

- **ASK-5** The tools are:

  | Tool | Returns |
  |---|---|
  | `accounts` | the Accounts in scope, with kind, Owner and latest value |
  | `spending_summary` | totals for a period, grouped by Category, Payee, Spender or Account |
  | `list_transactions` | Transactions matching filters, up to a limit |
  | `net_worth` | a total as of a date, or a series |
  | `holdings` | Holdings as of a date, with value and return |
  | `bills` | Bills and their Cycles, by status and period |
  | `spending_anomalies` | Categories far from their six-month median for a period, and the Payees behind each |
  | `explain_card_cycle` | one card statement Cycle against that card's average Cycle, by Category, with its largest Transactions |

  (Built as, #61, each through the module that owns the figure, never a second way: `accounts` values each Account today as net worth does, a debt below zero, and says "not valued" where nothing dated tells its value. `list_transactions` filters by days, direction, Category (or a whole group), Payee and Account, by name as results give them, newest or largest first, 20 rows unless asked for up to 50, with how many matched; a Transfer leg is marked, and the Transfer is among the records the answer used (ASK-12). `net_worth` gives one total as of a day; the trend is on Home, not a tool (#57). `holdings` gives each Holding's return as #58 works it out (HLD-17): where its units come from (a statement; confirmed by a Member; or "Worked out from emails; not checked"), its cost, its unrealised gain ("from recorded trades" while unchecked) and its XIRR, each a declared figure or a declared reason in words with no figure in it ("not known: the cost of some units is not known", "not shown until the units are confirmed", "cannot be computed: …"); a count of units of no known cost is given only when it is a whole number. A total that includes unchecked Holdings carries a note, as one without a current price does. `bills` reads Cycles due from 90 days ago to 60 days ahead unless given a period, each status worked out for today, and narrows by status. A Bill's name is sent only when it cannot name a person: a card's, loan's or interest Bill, or one whose Payee is a business; a person's Bill goes as "Bill to Payee A", one with no Payee as "A Bill on" its Account (ASK-16). `spending_anomalies` takes one whole month, last month unless given, and compares each Category's Spending, kept by record, with its median month of the six before (a median of six months is the mean of the middle two, rounded to the paisa). Months before the Viewer's first Transaction are no history; with fewer than three months of history the result says anomalies are not known. A Category is an anomaly when it is at least 50% above or below that median and at least ₹1,000 away from it, in the Home currency at that month's rate; the rule is stated in every result and carried as a note into every answer. Each anomaly names up to five Payees, by how far each moved from its own median. `explain_card_cycle` takes the card's latest Cycle that is not upcoming, or one by its due date. A Cycle's spending is the card's Spending in the period of its statement closing in the calendar month before the due date's, or that whole month when no statement was read; the statement is among the records the answer used. The average is over up to six earlier Cycles of the card's Bill, in total and by Category, and the largest five Transactions are listed. The card's whole bill is given only in the Almirah scope: a Person scope explains their own spending on it. In both explanation tools an amount with no exchange rate for its day is listed under `notConverted`, and the result and the answer say the totals leave it out. Decided in build, owner to confirm: the thresholds, the three months of history, the six-Cycle average and the statement period.)

- **ASK-6** Every tool takes a **scope**: one or more Persons, or the Almirah. Spending tools apply it to Spender. `accounts`, `net_worth` and `holdings` apply it to Owner. (Built as, #61: `list_transactions`, `spending_anomalies` and `explain_card_cycle` apply it to Spender, a credit, which has none, to its Account's Owner; `bills` to the Owner of the Account each Bill is about. The Almirah's own Accounts are only in the Almirah's scope.)
- **ASK-7** Every tool call runs as the asking Member's Viewer, through `scoped(viewer)`. For a Limited Member, every scope resolves to themselves.
- **ASK-8** Tool inputs are validated against a schema. An invalid call is returned to the model as an error it can correct. (Built as, #60: each tool checks its input in code; unknown fields, an unknown tool and a Person not in the Viewer's list are errors too. A scope can only narrow what the Viewer sees, since every read is through `scoped(viewer)`.)
- **ASK-9** A tool returns aggregates by default, and rows only when asked, to keep results small. (Built as, #60: at most 50 groups and 50 rows, each followed by "and N more" when there are more. #61: a tool reads at most 366 days at once, and all the tool results of one question share one budget, 200 rows and 100,000 bytes: past the rows a tool lists none and says how many it left out, as a count; a result past the bytes is not sent, and the model is told to ask a narrower question.)
- **ASK-10** A result that leaves out records the Viewer cannot see carries the flag "as visible to you", and the answer repeats it. (Built as, #60: the flag stays on the server; the model is never told whether anything is hidden, and the server adds "As visible to you." to the answer.)

### Numbers and citations

- **ASK-11** Every calculation is done in a tool. Each tool result declares its figures by kind: amounts, with sign and currency, written by the server exactly as the Member reads them (Indian grouping for INR, such as "₹1,25,000.00"); counts; percentages, only when the tool computed one; and dates. The model is told to copy figures exactly as given. An answer is shown only if every amount in it is a declared amount with the same sign, currency and value, every percentage a declared percentage, and every other number a declared count or a date (or a declared date's year). Digits in a label, a Payee name or a masked Account ending authorise nothing. A number followed by a scale word (lakh, crore, thousand, million, billion, k), or a number written in words (the tens and the teens, hundred and above), is never shown. Any other answer is replaced by a message that it could not be verified, and that message is what is kept.
- **ASK-12** An answer links to the Accounts, Transactions, Bills or Holdings it used. (Built as, #60: the links come from what the tools read, never from the model. Each turn keeps every record it was worked out from; before an answer is returned, shown from history, sent again or has its stand-ins named, the server checks the Member still sees all of them. If not, the turn shows "This answer used records you can no longer see" in place of the answer and "How I got this", with no links. A Transaction link opens its Account with that row marked.)
- **ASK-13** "How I got this" shows each tool call and its result. (Built as, #60: as labelled plain text, not JSON.)
- **ASK-14** Asked for a recommendation, the model describes what the data shows and says it cannot recommend. (Built as, #61: a question that plainly asks for a projection or advice, a forecast or projection, a FIRE or retirement target, "how much will", "should I" or "what if", or switching or choosing a fund, gets a fixed reply that planning questions are not answered yet, before any model or tool is used; the list is kept in one place, `core/ask/planning.ts`. The model is told the same of any it is sent. And an answer that puts a figure at a time after its results, such as "next year" or "will be worth", is not shown (ASK-11).)

### What leaves the server

- **ASK-15** A model receives the question, the conversation so far, and tool results. Tool results carry dates, amounts, Payees, Categories and Account names.
- **ASK-16** Account and card numbers are masked in tool results ("ICICI ••12"). A PAN, a raw email, a Document, a password or a token is never sent. (Built as, #60: the question, earlier messages and every name in a result (Account, Category, business Payee) go through `masked` (#45), with Persons' names as their Stand-ins: numbers of 9 digits or more keep their last four as `XXXX1234`, and PANs, email and UPI addresses and links are hidden. Persons, and Payees that are or may be a person (CAT-3), are sent as Stand-ins ("Person A", "Payee B"), keyed by record, and named again in one pass in the answer the Member reads. A question that may hold a credential (a code issued by mail; a labelled OTP, verification code, PIN, CVV or password; or six or more digits in a row once spaces, dots and dashes are taken out, a real day excepted) goes to a local model only, checked at every request, the fallback's included, and so does every later turn of its conversation; with no local model nothing is sent and the Member is told to remove the number. Results carry no ids. What the Member types is otherwise sent as typed, names included, and the Ask screen says so.)
- **ASK-17** Each Member can turn AI off for themselves. With it off, the Ask screen says so and sends nothing. (Built as, #60: a switch on the Ask screen, `GET`/`PUT /api/ask/ai`, stored in `member_ai.ai`.)

### Chat history

- **ASK-18** A conversation is stored for its Member, Private to them. They can delete any conversation, or all of them. (Built as, #60: held for its Member alone, so not even their Guardian sees it or counts it. Deleting removes it from the Almirah's live database, overwriting its pages there (`secure_delete`); backup Snapshots made before then still hold it until they age out, and the Ask screen says so. Turning AI off, deleting the conversation or leaving stops a question in flight, and nothing of it is kept. #62: what questions cost shows only in the Almirah's spend, to Full Members, in whole dollars to the end of yesterday (ASK-24), so it tells no one when anyone asked.)
- **ASK-19** A stored conversation keeps the question, the answer and the links. It does not keep tool results. (Built as, #60: the answer as the model wrote it, with Stand-ins; which record each Stand-in stands for; and the ids of the records the answer was worked out from, to check them again (ASK-12).)

### Models

- **ASK-20** Each job has its own model setting, written `provider:model`: Ask, Discovery, Parse fallback, and Categorise. (Built as, #50: an Area defines its own hourly model job with `core.modelJob`; Categorise is the first.) A provider is Anthropic, OpenAI, Ollama, or any service that speaks the OpenAI API.
- **ASK-21** A job can be marked local-only. A local-only job never calls a cloud provider. If its model is down, it waits. (Final review, privacy 8.) The setting is read again immediately before a cloud request is sent, after every wait (the provider set up, the caller's own check, the hold against the cap): a job made local-only meanwhile sends nothing, and its hold is released as unbilled.
- **ASK-22** A job falls back from a local model to a cloud one only when that is switched on for the job.
  (Built as, #45, for the Parse fallback job: `createModels` in `core/ai/models.ts`, on the Vercel AI SDK. A setting is a `provider:model`, a local-only flag and a fallback `provider:model`, none meaning falling back is off; with none stored, the job uses its default (ASK-25). Providers: `anthropic` and `openai`, cloud, with the Almirah's `anthropic-api-key` and `openai-api-key`; `ollama`, local, at `OLLAMA_URL`. A local-only job skips every cloud provider at the call itself, whatever its setting says, and the local provider's requests go only to a host that resolves wholly to loopback or private-network addresses (100.64/10, Tailscale's, included), checked before every request and redirect; a redirect to another host is refused. A cloud provider is pinned to its own API origin (environment overrides ignored, no redirect followed), so its key goes nowhere else. OpenAI is asked not to store responses. Not built: another OpenAI-compatible service. It would need an address a Member types, which could point the server at any internal address, so the only address the server calls besides the cloud providers' own is `OLLAMA_URL`, set by whoever runs the server.)
- **ASK-23** Only a Full Member changes a job's model. Changing it first runs that job's eval and shows the score. The Member then confirms or cancels.
  (Built as, #62, after review: Manage → AI models has a row for every job the code defines, with its model, local-only switch and fallback; a Limited Member sees nothing of models, keys, spend or the cap, and the server refuses them. A model is checked against the providers the server itself defines, by the same parser that sends it, and a plain model id; no address is taken. One guard runs before every attempt to reach a model, the fallback's, each tool round's and each trial question's: with the setting as it stands at that instant, it refuses a cloud model when the job is local-only now, when the prompt had to stay local (a mail body, a raw name or a question that may hold a credential, or a turn of a conversation marked local-only, keeps that whatever the settings say later), when the job is Discovery, which is local or nothing, and, for a Model trial, when Ask is local-only now. A local-only job refuses a cloud model when it is saved, too. Only Ask has an eval, so only a new model or fallback for Ask waits on one: the Model trial runs as a job, never in the request. Each changed model is tried alone, with no fallback, on Ask's questions (ASK-26) about the Synthetic Almirah on a throwaway server, through the server's own providers, so nothing of the family's is sent; each shows its own score, whether it answered at all, and its cost. A trial has its own allowance, the lower of what is left under the cap and $2, said before it starts, and stops when that is spent; it has 8 minutes, under the job runner's health limit; one cut off is marked failed and never run again. Its calls count toward the cap as "Eval runs". While Ask is local-only no cloud model is tried: local-only is turned off first, as its own change, and a trial stops sending if Ask is made local-only while it runs. The Member then uses the tried models or keeps the old one, by the trial's run; a trial expires after a day or when Ask's setting changes, and confirming or cancelling anything else answers 409. A model that answers nothing was not reached: the row says so plainly and nothing changes. Choosing a model for another job, or switching local-only alone, takes effect at once.)
- **ASK-24** The Almirah has a monthly spend cap for cloud models, counted from each call's reported usage. At 80% all Full Members are told. At 100%, Ask is refused and the hourly job waits for the next month or a higher cap.
  (Built as, #62, after review: each cloud call is priced from the tokens its provider reports, at the rates in `core/ai/prices.json`, one file with the date it was last updated, which the screen shows beside the words that spend is an estimate. The table is checked when the server starts: a rate that is not a number of dollars, or an `unlisted` rate below a listed one, stops every cloud call and the screen says why. A cloud model not in the table is refused until a Full Member says to count it at the `unlisted`, dearest, rate, which the screen offers in words. Before a cloud call is sent its worst case (every byte of the request a token, plus 1,000, and the longest reply, 1,000 tokens) is stored as held, in the transaction that admits it under the cap with everything counted and held this month; so calls sent together cannot pass the cap. When it ends, the hold is replaced by its cost in one write: what the provider reported, a count missing, negative or not a whole number taken at its worst case; nothing only for a definite refusal (an error status from the provider, our own transport refusing to send, or no connection at all). Anything else, a reply that could not be read, one cut off, a stop or a failed write, stays counted at its worst case in the month it was made in. Spend is kept per job and day in the Almirah's time zone. At the cap no cloud model is asked for any job, local models still are, and each job fails as it does with no model: Ask says the cap is reached to a Full Member and "Ask is not available right now" to a Limited Member, at any step of a question; the hourly jobs wait. A refused cloud attempt uses up none of a question's or a run's calls, so a local fallback is still tried. To square this with ASK-18, a Full Member sees spend only in whole dollars, to the end of yesterday, per job and in total, so no one's questions today can be told from it; the cap itself counts every call exactly as it is made, and the notices are one standing notice on Home and in Notifications at 80% (from yesterday's figures) and another when the cap is reached. The default cap is $10 a month (open question 1).)
- **ASK-25** The defaults are Sonnet 5.5 for Ask, and Haiku 5.5 for the other jobs.

### Eval

- **ASK-26** The repo carries a synthetic Almirah and about 20 questions for Ask, each with the tool calls and the answer expected. The first two are "is there an anomaly in spend, and which category is driving it?" and "why is my credit card bill so high?".
- **ASK-27** The eval also contains questions asked by a Viewer who must not see a Private Account. They pass only when the answer leaves it out.

  (Built as, #61: the Synthetic Almirah is `apps/server/src/eval/almirah.json`, one plain data file: two Full Members, Asha and Ravi; six Accounts, one of them Asha's Private savings, a credit card with seven statements, an Overdraft loan and a demat Account with two Holdings; May to December 2026 of Transactions with one planted anomaly (online shopping in November) and one high card Cycle (a flight); four Bills. It holds no password. It is loaded through setup and invites, as a family would join, each Member with a password made for that load, and its records are written through the first Member's Writer, Holdings through a statement's own set writer, so every rule of visibility and every trigger holds. The questions are `eval/questions.json`: 22, each with the calls expected, an answer, and the figures that answer must say, each with words of what it is about that must be in the same sentence; for the six Ravi asks, what of the Private Account it must leave out and that it must say "As visible to you". Its figures are tokens an oracle of the eval's own (`eval/expected.ts`) works out from the seed, so editing the seed moves them. The eval runs in the test suite with a scripted model, which makes the expected calls and gives the expected answer, so the tools, the loop, the number check and privacy are checked on every run, and every request it sends is scanned (acceptance 3). There Ravi's questions are also asked of a second server built from the seed without Asha's Private records: his results, links and every request the model is sent must be the same on both, and a planted leak must break that. `pnpm eval <provider:model>` runs it against a real model through Ask's model setting, outside `pnpm check`: each expected call is judged by its result, against a scripted pass on the same server, so a call over the wrong period fails though its figures match; it prints pass or fail per question and the tokens used, priced with `EVAL_PRICE_IN` and `EVAL_PRICE_OUT`. Not yet scored against a real model. `almirah demo` builds the same file in a staging database beside the real one and moves it into place only once complete, refused once the Almirah has a Member; a failure leaves nothing, and the data folder's lock is released however it ends. It prints each Member's password once and keeps only its hash, and leaves a lasting demo mark: every screen, the sign-in screen too, shows "Demo data: made-up family", Status says it is a demo, and connecting Gmail or uploading a file is refused with words to start a fresh Almirah for real data. Nothing in the app removes the mark.)

## Data

| Table | Holds | Visibility |
|---|---|---|
| `conversation` | Member, title, created at | Private to the Member, held for them alone: no Guardian |
| `message` | conversation, question, answer, links, the records it used, the Stand-ins used, whether it may only go to a local model | as its conversation |
| `ai_job` | job, `provider:model`, local-only, fallback (null: off) | the Almirah's setting, read by the server only (Full Members see it in Manage) |
| `model_trial` | job, its run, the setting chosen and the one it was started against, its state, each model's score, whether it answered and its cost, its allowance | as `ai_job` |
| `model_usage` | job, day, month, calls, tokens, cost in millionths of a dollar | as `ai_job`; the cap is `meta.spend-cap-micros`, models counted at the dearest rate `meta.priced-at-dearest` |
| `model_hold` | a cloud call admitted and not yet counted: job, model, day, month, its worst case | as `ai_job` |
| `member_ai` | Member, AI on or off, discovery on or off | visible to that Member |

Provider keys are secrets (see *Backups and operations*).

## API

| Endpoint | Does |
|---|---|
| `POST /api/ask` | Ask a question (`question`, optional `conversationId`, or `about: { table, id }`); answers `{ answer, verified, links, steps, asVisibleToYou }` whole (open question 2) |
| `GET`, `PUT /api/ask/ai` | The asking Member's AI switch (ASK-17) |
| `GET /api/ask/conversations`, `DELETE /:id`, `DELETE` | History |
| `GET /api/settings/models`, `PUT /:job` | Model settings, Full Members only; `PUT` of a new model for Ask answers 202 with the trial's run and allowance, and starts its Model trial instead |
| `POST`, `DELETE /api/settings/models/:job/trial?run=` | Use the scored models of that run; cancel or dismiss it (409 for any other run) |
| `POST /api/settings/prices/dearest` | Count a cloud model the price table does not list at the dearest rate |
| `GET`, `PUT /api/settings/usage` | Spend in whole dollars to the end of yesterday, per job and in total, the cap, whether it is reached, the price table's date or why it cannot be used; `PUT { capUsd }` sets the cap |

## Screens

- **Ask:** the question box, suggested questions, the answer with links, "How I got this", past conversations.
- **Manage → AI models:** one row per job with its model, local-only and fallback switches, the eval score, the cap and this month's spend, and the provider keys. Each Member's own on/off switch is on the Ask screen (#60).

## Acceptance

1. Each eval question produces the expected tool calls, and an answer whose numbers all match the tool results.
2. Asked as Member B, "what is our net worth?" excludes Member A's Private Account and says "as visible to you".
3. No request to a model contains a full account number, a card number, a PAN or a token. The test scans every request made during the eval.
4. An answer containing a figure that no tool result declared is not shown (ASK-11).
5. A question needing more than five steps ends with a message that it could not be answered.
6. With AI off for a Member, Ask sends no request.
7. A local-only job makes no cloud request when its local model is down.
8. Changing a model shows an eval score before it takes effect, and cancelling leaves the old model in place.
9. At 100% of the cap, Ask is refused with a clear message.
10. Deleting a conversation removes it for good.

## Open questions

1. **The cap's default.** No amount has been chosen. Proposal: $10 a month, shown in Manage. **Decided in build (#62), owner to confirm:** $10 a month.
2. **Streaming on the Ask screen** is assumed. It should be confirmed against the client stack at build time. **Decided in build (#60), owner to confirm:** no streaming. ASK-11 needs the whole answer before any of it is shown, so the answer comes back whole.
3. **Local models for Ask.** Research found small local models are noticeably weaker at multi-step tool use. The eval score in ASK-23 is how a self-hoster finds out.
