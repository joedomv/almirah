# Spec: Sources and capture

**Status:** approved by the owner on 2026-12-09. Decisions come from [ADR 0005](../adr/0005-v1-capture-sources.md), [ADR 0013](../adr/0013-parsing-alert-emails.md), [ADR 0009](../adr/0009-areas-and-the-shared-core.md) and [ADR 0007](../adr/0007-secrets-and-encryption-at-rest.md).

## Purpose

Get a family's financial emails and files into the Almirah as Captures, with no manual entry, and without reading anything a Member didn't agree to.

## Scope

- **In:** connecting Gmail, Tracked senders, fetching mail, labelling it, uploads, Documents, turning emails into Captures, the hourly job, Review items raised by capture.
- **Out:** what a Capture becomes (see *Accounts and Transactions*), Payee and Category suggestions (see *Categories, Payees and Bills*), INDmoney Cross-check and market data (see *Holdings and net worth*).

## Requirements

### Connecting Gmail

- **CAP-1** A Member connects their own Gmail through Google's OAuth screen. The Almirah requests the `gmail.modify` scope only. Google's callback never connects anything: it holds the agreed account, with its address, for the Member who started (amended after review, 2026-12-10). That Member, signed in to the app, is asked "Connect <address>?" and confirms or discards it; only the confirmation keeps the refresh token and starts fetching. An account not confirmed within 10 minutes is dropped with its token. The same flow serves the web and the iOS app.
- **CAP-2** The refresh token is stored as a secret (ADR 0007). The access token is kept in memory only.
- **CAP-3** A Member can disconnect at any time. Disconnecting deletes the token, and keeps Captures already made. When a Member leaves (HH-27), their connection and token are deleted, never handed to anyone else; their Captures follow the Private rule like any record (Private ones go, shared ones get a new Owner, which may be the Almirah).
- **CAP-4** When Google rejects the token, the Almirah stops fetching for that Member and raises a "Reconnect Gmail" item in their Notifications.

### Tracked senders

- **CAP-5** The Almirah keeps one list of Tracked senders, shared by all Members. Each entry has an address or domain, the Area it belongs to, and who added it.
- **CAP-6** The Almirah ships with a built-in list of senders for the v1 banks (HDFC, ICICI, IDFC, Kotak), the depositories and the registrars. A built-in sender becomes Tracked for an Almirah when a Full Member confirms it, during onboarding or in Manage → Sources. (The list is in `core/sources/sources.ts`. The banks are listed by their `.bank.in` alert domains, seen in real alert mail on 2026-12-06 (`hdfcbank.bank.in`, `icici.bank.in`, `idfcfirst.bank.in`, `kotak.bank.in`), and by their older domains for older mail; the depositories' and registrars' domains are not yet checked against real mail.)
- **CAP-7** Adding a Tracked sender starts a backfill of that sender's mail for every connected Member.
- **CAP-8** Backfill reaches back 24 months by default. A Member can choose a different depth when they add the sender.

### Fetching and labelling

- **CAP-9** Every 5 minutes, for each connected Member, the Almirah asks Gmail for messages from Tracked senders that it has not seen. (Final review, health 4.) A fetch handles at most 50 messages, and stops between messages once it has run five minutes; the rest are fetched by a job queued behind other work.
- **CAP-10** The Almirah fetches only messages that match a Tracked sender, or carry the `Almirah/Include` label. It never fetches or stores any other message. Gmail's search only narrows: each message's sender and label ids are checked from its metadata before its body is downloaded, and again before it is stored. A Tracked sender is a plain address or domain (letters, digits and `. _ + -`).
- **CAP-11** A message with the `Almirah/Skip` label is never fetched.
- **CAP-12** A message is processed once. Its Message-ID header is recorded for the inbox's Person, and a second arrival of the same ID is dropped (and labelled again, so it is not asked for again).
- **CAP-13** After handling a message, the Almirah labels it `Almirah/Processed`, or `Almirah/Failed` when no Capture could be made (today: the message has no text or HTML body). A message no rule matches is still a Capture, of kind `unmatched`, which the hourly job (CAP-21) takes up. The Almirah creates its four labels in each connected Gmail.
- **CAP-14** The Person a message belongs to is the Member whose inbox it came from.

### From message to Capture

- **CAP-15** Each message gets a **kind**: an Area and a type, such as `finance.alert.hdfc.upi-debit`. The kind comes from the rule that matched.
- **CAP-16** Rules run when the message arrives. A rule is one anchored pattern for one sender and one email type. A match produces a Capture at once. (Rules live in their Area, `areas/<area>/parsers/`, and are matched before the database transaction opens, against the first 20,000 characters of the body as one line of words: the text part, else the HTML part converted to text. The Capture keeps the body as it came. A pattern covers the alert's whole body, so a mail that quotes an alert is not read as one. An amount must be grouped the Indian or the Western way with at most two decimals and not be zero, and a date must exist; otherwise the Capture goes to Review and makes no Transaction. The Capture goes to its Area's handler in the transaction that stores it, ADR 0009. Amended after review, 2026-12-10.)
- **CAP-16a** (Added 2026-12-11, #58 review finding 8.) An email from a Tracked sender, or one labelled `Almirah/Include` (final review, privacy 2), is read by a rule, the hourly job or a statement reader only when Gmail's own Authentication-Results header for that message says the From domain sent it: DMARC passing for that domain, or DKIM passing with a signing domain aligned to it (the same domain, or one of its parents; never a child of it, which may belong to someone else: final review, privacy 1). Only Gmail's own header counts: the topmost, added by `mx.google.com` on receipt; one lower down, or from another host, may be the sender's own and is never trusted. It is asked for with the metadata request that checks the sender, before the body is read. Otherwise no rule and no model reads it: it is kept as a Capture of kind `sources.unverified` with one Review item for the inbox's Member ("could not confirm who sent this"), dismissed once read, and its attachments are not fetched. It keeps no body: only its From, Subject and Date lines (final review, privacy 3).
- **CAP-16b** (Added 2026-12-11, #58 review finding 10.) The rules read an email before any of its attachments is fetched. A rule may say its emails' attachments are never fetched or kept: INDmoney's US stock deposit, whose PDF is a remittance form nothing reads.
- **CAP-17** A Capture holds the kind, the raw text, the fields read from it, the Source, the Person, and which rule or model produced it (`rule:<id>`, such as `rule:hdfc.upi-debit`). (Final review, privacy 5.) The fields are stored, routed and matched with every run of nine or more digits cut to its last four, the rest `X`, as a statement's words are (TXN-25): so a Transaction's description, a Payee alias, a Bill and its mandate id never hold a long number whole. Only the raw text keeps the email as it came. Migration `0038_finance_masked_numbers` masks what was stored before.
- **CAP-18** A one-time-password message is ignored. It is recognised from its body, never from its subject. (Built as: the core recognises it before any rule, whoever sent it, by a mail that opens by issuing a code ("123456 is your One Time Password", "Your OTP: 123456"), so an alert that only mentions an OTP is never set aside; the message is marked seen and labelled, and no Capture is kept, so its code is stored nowhere. #42. Final review, privacy 3: the check runs before anything is stored, also for a mail whose sender could not be confirmed, and such a mail's attachments are not fetched.)
- **CAP-19** An "upcoming payment" message produces a Capture of kind *upcoming*. It never produces a Transaction. (Built as: kinds `finance.upcoming.*`, whose fields give the day it is due; the Capture keeps status `new` and stays the inbox Member's until Bills use it. #42. Since #52: on the one confirmed Account it names, it suggests or updates its Bill (CAT-17, CAT-23) and becomes `merged`; until then the daily Bills job tries it again.)
- **CAP-20** Every rule has at least one fixture: a made-up message that keeps the real wording. The test suite runs every fixture.

### The hourly job

- **CAP-21** Once an hour, the Almirah handles the messages no rule matched, in this order:
  1. look up the sender and subject in the verdict table;
  2. if there is no verdict, run the keyword and domain check;
  3. if it passes, ask the model for a verdict from From and Subject only, and store it;
  4. for a "read it" verdict, ask the model to extract the fields from the body.

  (Built as, #45: the job `hourly-mail` in `core/sources/hourly.ts`, with the Parse fallback job's model (ASK-20). Step 2 passes a message from a Tracked sender, or labelled `Almirah/Include`, whose subject names money (debit, payment, statement, card…) and no marketing word (offer, sale, newsletter…); one that fails is stored as "ignore", decided by keyword. Step 3 sends the sender's address and the normalised subject (CAP-23), not the display name or the raw subject. Step 4 sends the body alone as the rules read it (never its headers, not even Date), masked first: a number of 9 or more digits, or padded with X or stars around at least 4 (`4111-XXXX-XXXX-7302`), keeps its last four (`XXXX7302`); an international phone number, a link, an email address or UPI id, an IFSC code, a PAN, the word after "password", "PIN", "OTP" or "CVV", and the Almirah's Persons' names are hidden. Payee and merchant names are sent (ADR 0006). A body that issues a one-time code or a password, or holds a sign-in link, is never sent unless the job is local-only: it goes to Review unread. One run makes at most 50 model calls (a fallback's included), 30 seconds each, and stops after 10 minutes; it reads waiting Captures a page at a time, takes (claims) each before asking the model, and places it only if it is still taken, still waiting and its verdict still says "read". The rest waits for the next run. A reply must be complete, at most 1,000 tokens and 256 KB, and exactly one JSON object with only the fields asked for; anything else is no answer. An "ignore" verdict sets the Capture aside (status `ignored`); a Member's override to "read" brings it back at the next run, and the `Almirah/Include` label overrides "ignore" (ADR 0013). A model answer that gives no verdict leaves its message waiting, and that subject is not asked about again in the same run. A message that a rule reads records its subject as "read", decided by rule.)
- **CAP-22** A model's extraction becomes a Capture only if all of these hold: the amount appears verbatim in the message; the account's last four digits appear verbatim and belong to a known Account; the date is within three days of the message's date. Otherwise it becomes a Review item. (Built as, #45: the Area checks the answer in code, as the inbox's Member, against the original body. Amount, direction, account digits and day must all stand in one completed payment: one sentence that says money moved one way ("debited", "credited"), says nothing of a balance, limit, due or future payment, whose first marked amount is the reply's, which writes the reply's day, and which holds an account or card number (padded, 9 or more digits, or named as one) ending in the reply's digits. None, or more than one, sends it to Review. The day must also be within three days of the message's Date header, which must be readable. A description the body does not hold is dropped. The known Account is the one Account, among the Member's own and the Almirah's, with an identifier ending in those four digits; the model never names the Account, its Owner or the Person, and never proposes an Account. A value that fails its check is left out, so the Area's routing raises the item: `finance.unreadable` for an amount, date or direction, `finance.no-account` for the account. One that passes is a Capture of kind `finance.alert.model`, `produced_by: model:<provider:model>`, placed and merged like a rule's. Its reference is always empty, so it merges only through Review.)
- **CAP-23** The subject is normalised before lookup: digits, dates and names are replaced with placeholders, so "Statement for November-2026" and "Statement for October-2026" share one verdict. (Built as, #45: masked as in CAP-21, then each word of the Almirah's Persons' names (in any script), the words after a greeting ("Dear MEERA SAMPLE"), month names, numbers written as words and every run of digits become `<name>`, `<month>` and `#`, and it is lower-cased.) The verdict table is the Almirah's lookup for every inbox, but a Member is shown a subject's text only if it has appeared in their own inbox; the subjects other Full Members' inboxes had are shown as a count for that sender, with no text, and only the Member who saw a subject can change its verdict. Only Full Members' mail and Members' overrides write the Almirah's verdicts: a Limited Member's mail uses them, and keeps a verdict of its own for a subject they lack, which no one is shown, so it never changes a subject, a verdict, its source, a count or the "needs a rule" flag a Full Member is shown (CAP-33). (Amended after review, 2026-12-10.)
- **CAP-24** When the model has extracted the same sender and subject 5 times, the Almirah flags it "needs a rule" in Manage → Sources. Only the readings of Full Members' mail count; a Limited Member's never do (CAP-33). A reading counts when its Capture is placed, in the same transaction. (Amended after review, 2026-12-10.)
- **CAP-25** If the model is unavailable, unmatched messages wait for the next run. Nothing is lost and nothing is guessed.

### Discovery

- **CAP-26** Once a day, for each Member who has discovery turned on, the Almirah reads From and Subject, never the body, of new mail from senders that are neither Tracked nor dismissed.
- **CAP-27** Likely senders become Review items for the Member whose inbox they came from, with three answers: Track, Ignore, Ask later.
- **CAP-28** Each Member can turn discovery off. A Member's dismissed senders are their own.
  (Built as, #46, corrected after review: the daily job `sender-discovery` in `core/sources/discovery.ts`. It reads the window since its last run (the first run: from 30 days before the Gmail connection) a page at a time, each message with Gmail's metadata format behind a `fields` mask: the From and Subject headers and the receipt time, nothing else. At most 500 messages per inbox per run, and a run stops after 5 minutes or at its last model call; where an inbox stands is saved after each page, so the rest is read the next day. Before every Gmail and model request, and inside every write, it checks again that the Member is Full, has not left, has discovery on, and that the scan is where this run left it; otherwise that inbox stops. A message Gmail has deleted is skipped; a saved page Gmail no longer knows starts the window again; an inbox Gmail refuses or rate-limits waits for the next day while the others go on. Mail labelled `Almirah/Skip` is left out. A sender is taken only from exactly one From header holding exactly one address that manual Track accepts, and the suggestion says it is what the mail claims, unverified. A sender at a personal mailbox domain (`PERSONAL_MAIL` in `discovery.ts`: gmail.com, outlook.com, yahoo and the like) is never suggested nor sent anywhere. A sender is likely when any of its subjects passes the hourly job's keyword check (about money, no marketing word) or its domain ends `.bank.in`. Discovery never calls a cloud model: only when every model the Discovery job (ASK-20) may call is local is it asked, with the sender's address and up to three subjects normalised as in CAP-23, through the same model path and per-run limit of 50 calls; a "none" answer sets the sender aside for 30 days, an unusable answer leaves it for its next mail, and when the calls are spent the rest waits for the next run. With a cloud model set, or a local one down, the keyword and domain check decides alone, since the Member still chooses. A suggestion is a Capture of kind `sources.new-sender` (the sender, the Area and up to three subject lines, those about money first; Private, the inbox's Person's) with a Review item of that kind held for them. It takes only Track, Ignore or Ask later, never a plain dismiss (409), and answering deletes the Capture with its subjects. Track is a Full Member's alone (a Limited Member is not offered it) and adds the address (never its domain) to the shared list, with a 24-month backfill; Ignore keeps the sender from being suggested to that Member again; Ask later holds back mail received in the next 30 days, by Gmail's receipt time. Turning discovery on from off reads only mail that comes after; a Limited Member is told it is off. Dismissed senders and the switch go with their Member when they leave.)
- **CAP-33** Only a Full Member changes the Tracked sender list. Discovery does not run for a Limited Member in v1: their inbox is searched for the shared Tracked senders only, so their subject lines are never shown to anyone else.

### Uploads and Documents

- **CAP-29** A Member can upload a file from the web (drag and drop) or the iOS app (file picker). It is theirs, Private if they say so. Only PDF, PNG and JPEG files of up to 25 MB are kept, and only when their first bytes match what their name and type claim and the file is whole (a PNG's first and last chunks, a JPEG's start and end markers; a PDF by opening it); the name is kept for display and never used as a path.
- **CAP-30** An attachment on a fetched message, or an uploaded file, is stored as a Document: named by its content hash, with an Owner and a Private flag. An attachment belongs to the inbox's Person and is Private; attachments of other kinds are left in the mail. An attachment is taken whether Gmail sends its bytes in the message or by an attachment id. Each new Document gets a Capture of kind `document` that points to it. A Document's file is served only after its record is read as the Viewer, as a download that is never rendered from the Almirah's own origin. A PDF is never parsed in the server's own process: opening it, trying a password and reading its text each run in a child process limited to 512 MB of memory and 30 seconds, killed past either, at most two at a time. A PDF that is killed or cannot be read is still kept, marked not readable, and a `document.unreadable` Review item tells its Owner.
- **CAP-31** When a PDF needs a password, the Almirah tries the passwords stored for its Owner, loading the document only, never reading its text. If none works, the Document is locked and a `document.needs-password` Review item asks its Owner alone for one; they give it in Manage → Documents, which answers the item. A password is stored, as a secret of the Person (`pdf-password:<id>`), only when it opens one of their locked PDFs, and it then opens every one it fits. It is never shown again.
- **CAP-32** Uploading the same file twice creates one Document. Another Owner's copy is their own Document, and the file is still kept once.

## Data

| Table | Holds |
|---|---|
| `gmail_connection` | Person, Google account address, status (connected, rejected, disconnected), when connected and when rejected, when last fetched, where discovery's scan stands (the window and Gmail's page). The refresh token is a secret (`gmail-refresh-token`, owned by the Person), never a column |
| `tracked_sender` | address or domain, Area, added by, built-in or not |
| `dismissed_sender` | Member, address, until when (none: Ignore; a time: Ask later) |
| `member_ai` | Member, discovery on or off (ask.md's AI switch joins it with Ask) |
| `subject_verdict` | sender, normalised subject, verdict (read, ignore), decided by (rule, keyword, model, Member), times extracted by model, the Limited Member it was learnt for (none: the Almirah's shared verdict) |
| `subject_seen` | which Full Member's inbox had which shared subject; held for that Member |
| `ai_job` | per AI job: its `provider:model`, local-only, and the fallback `provider:model` (none: falling back is off) (ASK-20 to ASK-22) |
| `message_seen` | Person, Message-ID header, outcome (processed, failed) |
| `capture` | kind, Person, whether it carried `Almirah/Include`, the verdict it was set aside by, Private (on until something routes it), Source, raw text (From, To, Subject and Date lines, then the body), extracted fields, produced by, status (new, merged, review, ignored), Document if any |
| `document` | content hash, file type, name (for display), Owner, Private, Source (upload, gmail), locked, when added |

PDF passwords have no table: each is a secret owned by its Person (ADR 0007). Hints are not kept in v1.

## API

| Endpoint | Does |
|---|---|
| `GET /api/sources/gmail` | Each Member's connection and its state, whether the Google client is set up, and the redirect URI for the guide |
| `POST /api/sources/gmail/connect` | Starts the OAuth flow for the signed-in Member: answers the consent-screen address (409 until the Google client is set up, or when the address Google would send them back to is neither https nor localhost) |
| `GET /api/sources/gmail/callback` | Google's redirect. Needs no session: a one-use `state`, ten minutes long, says who started. Holds the agreed account for that Member and redirects to Manage → Sources with `?gmail=confirm`, or `?gmail=failed` |
| `POST /api/sources/gmail/confirm` | The signed-in Member connects the account waiting for them (404 when none is) |
| `DELETE /api/sources/gmail/pending` | The signed-in Member discards the account waiting for them |
| `GET /api/sources/gmail/found` | A Full Member's own inbox searched for the built-in senders not yet Tracked: each with how many emails and the earliest one's time (APP-28). Nothing is kept |
| `DELETE /api/sources/gmail` | Disconnects the Member's Gmail |
| `GET /api/sources/senders` | Lists Tracked senders, each with the subjects the Viewer's own inbox had (`{ id, subject, verdict, decidedBy, needsRule }`) and `fromOthers`, how many more other Members' inboxes had |
| `POST /api/sources/senders` | Tracks a sender (`address`, `area`, optional `months`, 1 to 240), Full Members only. A sender Tracked already answers 200 and changes nothing |
| `GET /api/sources/discovery` | Whether discovery runs for the Viewer: `{ on }`, never on for a Limited Member |
| `PUT /api/sources/discovery` | A Full Member turns their own discovery on or off: `{ on }`; from off to on, the scan starts from now |
| `GET /api/sources/discovered/:id` | A sender suggested to the Viewer, by its Review item: `{ id, address, area, subjects, canTrack }`; 404 for anyone else's |
| `POST /api/sources/discovered/:id` | The Viewer answers it: `{ answer: "track" \| "ignore" \| "later" }`, 204, and the suggestion's Capture is deleted; Track is 403 for a Limited Member; 404 for anyone else's |
| `PATCH /api/sources/verdicts/:id` | A Full Member sets the verdict of a subject their own inbox had: `{ verdict: "read" \| "ignore" }`; 404 for any other |
| `POST /api/documents` | Uploads a file (form fields `file`, `private`): 201 with `{ id, locked }`, 200 with the same Document when its Owner has it already, 413 over 25 MB, 415 for a kind not kept or a file that is not what it claims, 409 `{ error, needs: "backups" }` before backups are chosen (APP-26) |
| `GET /api/documents` | Lists the Documents visible to the Viewer |
| `GET /api/documents/:id/file` | A Document's file, as a download (404 for a Document the Viewer cannot see) |
| `POST /api/documents/passwords` | Gives a password for the Viewer's locked PDFs: `{ opened }`, or 422 when it opens none, and then nothing is stored. A body over 4 KB is refused (413) before it is read; after five wrong passwords in 15 minutes, or while one of theirs is being checked, the Person gets 429. A Person's password checks and uploads are worked on one at a time |
| `GET /api/review?area=…` | Lists Review items visible to the Viewer |
| `DELETE /api/review/:id` | Dismisses an item; 409 for a suggested sender, which takes an answer |

## Screens

- **Manage → Sources:** Gmail connection status per Member; Tracked senders, each listing its subjects as "parsed by rule", "read by AI" or "ignored"; the "needs a rule" flag; a discovery switch.
- **Notifications:** Review items raised here: a new sender, a PDF that needs a password, an extraction that failed its checks, "Reconnect Gmail". (Until Review exists, "Reconnect Gmail" is shown from the connection's state, not stored as an item.)
- **Upload:** from Manage → Documents.

## Acceptance

1. With the fixtures for the v1 banks loaded as incoming mail, every fixture produces the Capture its test expects, and no model is called.
2. A message from a sender that is not Tracked is never fetched. The test inspects the Gmail calls made.
3. The same message delivered twice produces one Capture.
4. A message titled "…without OTP" that reports a card spend produces a Capture. An OTP message produces none.
5. A message in a wording no rule knows produces no Capture on arrival, and one Capture after the hourly job, when its extraction passes the checks.
6. An extraction whose amount does not appear in the message becomes a Review item.
7. After one model verdict for a subject, a second message with that subject makes no verdict call.
8. With the model switched off, unmatched messages are still waiting after the hourly job, and are handled once it is back.
9. A second Member cannot see Captures or Review items from the first Member's proposed Accounts before those are confirmed (ADR 0012).
10. No log line and no model request contains an account number, a PAN or a token. The test scans both.

## Open questions

1. **Backfill depth (CAP-8):** is 24 months the right default?
2. **Fetch interval (CAP-9):** is 5 minutes right, or should Gmail push notifications replace polling later? Each regular fetch searches from a day before the last one; handled mail is left out by its label.
3. **Kotak:** the owner's inbox had no Kotak transaction alerts, so its rules can only be written once alerts arrive.
4. **Statements and CAS PDFs:** their parsing is not specified here. It needs its own spec, or a section in *Accounts and Transactions* and *Holdings and net worth*. (Bank and card statements: TXN-25 to TXN-28, built in #48.)
5. **Gmail search syntax:** the label form `label:almirah-skip` for `Almirah/Skip`, and `from:` matching a whole domain, are how Gmail's web search behaves; Google's API pages do not state either. Check both with a real account.
