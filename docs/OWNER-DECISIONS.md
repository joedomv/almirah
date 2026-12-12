# For the owner: what to confirm, and what to try

Finance v1 is implemented and in final review. Two lists follow.

1. **Decided in build, not yet confirmed.** Where the spec was silent, or the plan could not be built as written, the build chose. Each is one sentence, with its spec id and where it is recorded. Tick it to confirm it, or change the spec.
2. **Not built, or never checked against the real thing.** What v1 leaves out, and what was built and tested only against made-up data or a fake: never on a phone, a real Gmail inbox, a real model, a real cloud backup target, the real INDmoney service, Tailscale or an arm64 machine. Each says what you would do to check it.

Both lists were made by searching every spec, every ADR and the README for "owner to confirm", "decided in build", "not built", "not verified", "unverified" and "assum", and then the specs' open questions and the build notes. Each link names the requirement id, open question or ADR, and goes to the section that holds it.

## 1. Decided in build: to confirm

### Sources and Gmail

- [ ] A payment to a name in plain words that the bank did not mark as a business is treated as possibly a person's: it is asked about, never sent to a model ([CAT-13](spec/categories-payees-and-bills.md#payments-to-people)).
- [ ] Mail labelled `Almirah/Include` must pass the same sender check as a Tracked sender's: a message forwarded or sent from a sender Gmail cannot confirm is not read, even with the label ([CAP-16a](spec/sources-and-capture.md#from-message-to-capture)).
- [ ] The built-in senders found in a Full Member's inbox are searched by a job, when Gmail connects and then daily, and the result is kept for that Member alone, rather than searched each time Manage → Sources opens ([APP-28](spec/app-shell-and-onboarding.md#onboarding)).

### Categories, Payees and Bills

- [ ] Payees are kept apart by privacy: a Private Account's Transactions use that Owner's own Private Payees, every other Transaction the Almirah's shared ones, and aliases, rules, model answers and merges never cross sides; a Payee moves sides when its Account's visibility changes ([CAT open question 3](spec/categories-payees-and-bills.md#open-questions), [ADR 0014](adr/0014-categorising-and-detecting-bills.md#decision)).
- [ ] Bill reminders while the app is closed come only from the iOS app, as local notifications that say "A Bill is due" and nothing more, cleared on sign-out ([CAT-27](spec/categories-payees-and-bills.md#reminders), [ADR 0011](adr/0011-app-shell-and-navigation.md#decision)).
- [ ] The web app has no Web Push: it lists due and overdue Cycles in Notifications and on Home only while it is open, and the bar's badge counts Review items only ([CAT-28](spec/categories-payees-and-bills.md#reminders), [ADR 0010](adr/0010-packaging-and-remote-access.md#decision), [app-shell open question 2](spec/app-shell-and-onboarding.md#open-questions)).
- [ ] A card statement's printed total due sets the expected amount of the card's Bill and of its first open Cycle due within a month after the statement's last day; a Cycle a Member settled keeps its own amount, and HDFC's total is taken rounded to the rupee, as printed ([CAT-20](spec/categories-payees-and-bills.md#bills)).

### Ask and AI models

- [ ] "Explain this card bill" and "unusual spending" use these rules: a Category is unusual at 50% and ₹1,000 away from its median month, with at least three months of history; a card Cycle is compared with the average of up to six before it; a Cycle's spending is its statement's period, or the month before its due date when no statement was read ([ASK-5](spec/ask.md#tools)).
- [ ] The monthly cloud spend cap defaults to $10 ([ask open question 1](spec/ask.md#open-questions)).
- [ ] An answer is returned whole once its figures are checked, never streamed ([ask open question 2](spec/ask.md#open-questions)).
- [ ] No provider takes an address of its own: models are chosen only from the providers the server defines ([ASK-23](spec/ask.md#models)).
- [ ] Only Ask has an eval, so a model chosen for any other job takes effect at once, untried ([ASK-23](spec/ask.md#models), [ADR 0006](adr/0006-asking-questions-with-ai.md#decision)).
- [ ] A model trial may spend the lower of $2 and what is left under the cap, and runs for at most 8 minutes ([ASK-23](spec/ask.md#models)).
- [ ] Before a cloud call, its worst case is held against the cap: every byte of the request as a token plus 1,000, and a 1,000-token reply ([ASK-24](spec/ask.md#models)).
- [ ] The "near the cap" notice is worked out from spend to the end of yesterday, in whole dollars, while "cap reached" counts every call exactly ([ASK-24](spec/ask.md#models)).

### The app

- [ ] Home's first scope chip says "Almirah", the glossary's word and Ask's, not "Household" ([APP-8](spec/app-shell-and-onboarding.md#home), [ADR 0011](adr/0011-app-shell-and-navigation.md#decision)).
- [ ] A demo Almirah's banner says "Demo Almirah: made-up family", not "Demo data" ([GLOSSARY](../GLOSSARY.md)).
- [ ] Manage has no Areas section in v1: Finance is the only Area and has nothing to turn on or off ([APP-15](spec/app-shell-and-onboarding.md#manage), [ADR 0011](adr/0011-app-shell-and-navigation.md#decision)).
- [ ] A Member who leaves with a Private Account takes apart any Transfer between it and a shared Account: the shared side stays as a plain, uncategorised Transaction, counted as spending again ([HH-27](spec/household-and-sign-in.md#leaving)).

### Operations

- [ ] With no `SETUP_PASSWORD` in `.env`, the generated setup password is printed in the logs, by design; setting one avoids it ([OPS-12](spec/backups-and-operations.md#secrets), [README](../README.md#install)).
- [ ] While backups are neither set up nor put off for later, Sources import nothing: no Gmail fetch and no INDmoney check; a backfill waits and is retried ([APP-26](spec/app-shell-and-onboarding.md#onboarding)).
- [ ] The last backup target can be removed only by choosing "set up backups later" at the same time ([APP-26](spec/app-shell-and-onboarding.md#onboarding)).

## 2. Not built, or never checked against the real thing

### Sign-in and people

- **Passkeys in a real browser** behind HTTPS with `PUBLIC_URL` set were never tried. *To check:* on the real server's `https://` address, add a passkey in Safari under Manage → Devices and sign-in, sign out, and sign in with it ([HH-8](spec/household-and-sign-in.md#sign-in-and-devices)).
- **Passkeys in the iOS app** are not built: they do not work on a tailnet-only `ts.net` address. *To decide:* whether to offer one when the server has a public domain ([sign-in open question 2](spec/household-and-sign-in.md#open-questions)).
- **A real reverse proxy's client address** (`TRUSTED_PROXY`) was never tried; the README's gateway recipe is unrun. *To check:* put the Almirah behind your proxy, sign in wrongly five times from one device, and see that only that device is locked out ([OPS-7](spec/backups-and-operations.md#installing)).

### Sources and Gmail

- **The sender check against a real inbox.** CAP-16a reads Gmail's own Authentication-Results header, and was tested only against made-up headers. *To check:* connect a real inbox and see a real bank alert become a Transaction, not a "could not confirm who sent this" item ([CAP-16a](spec/sources-and-capture.md#from-message-to-capture)).
- **A `.ts.net` OAuth redirect.** Whether Google accepts a private name as the Gmail redirect address is unknown. *To check:* set `PUBLIC_URL` to the tailnet address and connect Gmail in Manage → Sources ([OPS open question 3](spec/backups-and-operations.md#open-questions)).
- **Gmail's search syntax:** `label:almirah-skip` for `Almirah/Skip`, and `from:` matching a whole domain. *To check:* label a Tracked sender's mail `Almirah/Skip` and see it is not read; track a domain and see mail from two addresses at it arrive ([CAP open question 5](spec/sources-and-capture.md#open-questions)).
- **The depositories' and registrars' sender domains** were never seen in real mail. *To check:* when a CAS or registrar email arrives, see it is from a built-in Tracked sender ([CAP-6](spec/sources-and-capture.md#tracked-senders)).
- **Kotak alert rules** are not built: no Kotak alert was in the inbox. *To do:* forward a Kotak alert to the build ([CAP open question 3](spec/sources-and-capture.md#open-questions)).
- **Biller notices** (an electricity bill's email, say) have no rule: none was seen. *To do:* supply one ([CAT-17](spec/categories-payees-and-bills.md#bills)).
- **HDFC's card alert and e-mandate alert for one payment** still wait in Review as a suspected duplicate, even with a Bill holding the mandate. *To decide:* whether they should merge by themselves ([CAT open question 4](spec/categories-payees-and-bills.md#open-questions)).

### Accounts, Transactions and statements

- **Statements still wanted:** a Kotak statement (no rule yet), a combined statement with two savings accounts, a card statement with an add-on card, and a second month of each. *To do:* supply them ([TXN open question 1](spec/accounts-and-transactions.md#open-questions)).
- **The Overdraft loan statement** has been seen with interest entries only; a deposit or withdrawal row is unseen. *To do:* supply a month with one ([TXN open question 4](spec/accounts-and-transactions.md#open-questions)).
- **Loan fields** (TXN-4) are not built; an Overdraft loan's rate is set on its interest Bill. *To decide:* whether v1 needs them ([CAT-29](spec/categories-payees-and-bills.md#bills)).
- **The three-day matching window** is a starting value. *To check:* watch Review for duplicates on real data, and tune it ([TXN open question 3](spec/accounts-and-transactions.md#open-questions)).

### Categories, Payees and Bills

- **Every threshold** (₹10,000 for Review, ₹200 for questions, three repeats, four and five days, 20%) is untested on real data. *To check:* use it for a month and tune ([CAT open question 2](spec/categories-payees-and-bills.md#open-questions), [ADR 0014](adr/0014-categorising-and-detecting-bills.md#starting-thresholds)).
- **Bill reminders never ran on a phone.** *To check:* on an iPhone with the app, add a Bill due tomorrow and see "A Bill is due" at 9 in the morning; sign out and see it gone ([CAT-27](spec/categories-payees-and-bills.md#reminders)).
- **Web Push** is not built, and whether it works for the Home Screen web app on iOS was never checked ([CAT-28](spec/categories-payees-and-bills.md#reminders), [app-shell open question 2](spec/app-shell-and-onboarding.md#open-questions)).
- **The general `notification_item` table** is not built: Notifications are worked out from each record ([app-shell Data](spec/app-shell-and-onboarding.md#data)).

### Holdings and net worth

- **NSDL's CAS** is not built, and its encryption is unchecked: none has been seen. *To do:* supply one ([HLD open questions 4 and 6](spec/holdings-and-net-worth.md#open-questions)).
- **A detailed CAS from CAMS or KFintech** is not built: there is none to read ([HLD](spec/holdings-and-net-worth.md#statements)).
- **An Instrument's price history** has no endpoint or screen ([HLD Data](spec/holdings-and-net-worth.md#api)).
- **Tiingo's real reply** has never been seen; the adapter follows its documentation. *To check:* set a Tiingo key in Manage → AI models, hold a US share, and see it priced the next day ([HLD-11](spec/holdings-and-net-worth.md#prices-and-exchange-rates), [HLD open question 7](spec/holdings-and-net-worth.md#open-questions)).
- **INDmoney's US stock emails** were seen only as their labels, and a sell email never. *To check:* see whole real buy, SIP and deposit emails become investment Transactions, and supply a sell email ([HLD open question 5](spec/holdings-and-net-worth.md#open-questions)).
- **The real INDmoney service.** The Cross-check was built and tested only against a fake: the figures' JSON types, the `asset_type` argument's other values, how a refused token is answered, whether its codes can be turned into ISINs, and how long a sign-in lasts are all assumed. *To check:* connect INDmoney in Manage, wait a day, and compare the Cross-check's Review items with INDmoney's app; note when it asks you to sign in again ([HLD open questions 1 and 2](spec/holdings-and-net-worth.md#open-questions)).

### Ask and AI models

- **Ask's eval has never been scored against a real model.** *To check:* `pnpm eval anthropic:claude-sonnet-5-5` with `ANTHROPIC_API_KEY` set, and read its pass count and cost ([ASK-27](spec/ask.md#eval)).
- **A local model for Ask** may be weaker at tool use. *To check:* run the eval against your Ollama model before choosing it ([ask open question 3](spec/ask.md#open-questions)).
- **Other OpenAI-compatible services** are not built: only the listed providers ([ASK-22](spec/ask.md#models)).

### The app

- **Accessibility:** no automated scan runs over every screen, and VoiceOver has never been tried. *To check:* on an iPhone with VoiceOver on, set up a Member, connect Gmail, confirm an Account and ask a question ([app-shell acceptance 9](spec/app-shell-and-onboarding.md#acceptance)).
- **The Offline copy on a phone.** Its files in Caches, the whole-file writes, the digest check, Quick Look, Data Protection, iOS emptying Caches, the Keychain's Member and pending sign-out, and the 15-second deadline on a slow network were never tried on a phone. *To check:* pin a Document, turn on airplane mode, open it; sign out and see the copy gone ([APP-19 to APP-22](spec/app-shell-and-onboarding.md#offline)).
- **The TestFlight steps** were written and never run. *To check:* follow [Building the iOS app for TestFlight](ios-testflight.md) once ([ADR 0010](adr/0010-packaging-and-remote-access.md#decision)).

### Backups and operations

- **Continuous database replication (Litestream)** is not built: the database leaves the server only in the daily Snapshots ([OPS-20](spec/backups-and-operations.md#backups), [ADR 0001](adr/0001-single-container-typescript-sqlite.md#decision)).
- **Litestream's targets and Backblaze's prices** were noted from memory ([OPS open question 2](spec/backups-and-operations.md#open-questions)).
- **A real cloud backup target.** Backups and restore ran only to a local folder; Google Drive, B2 and SFTP never ran, and Drive's rate limits and whether rclone needs its own Google client id are unchecked. *To check:* add your Drive or B2 as a target in Manage → Backups, "Back up now", then restore onto a spare machine with `almirah restore` ([OPS open questions 1 and 6](spec/backups-and-operations.md#open-questions)).
- **Host disk encryption** is documented, not built, and the TPM sealing steps for the master key were never run. *To check:* follow them on the host and reboot ([OPS scope](spec/backups-and-operations.md#scope), [OPS open question 5](spec/backups-and-operations.md#open-questions)).
- **Tailscale and Headscale.** Run in #69, short of the tailnet: the sidecar and the Almirah started together from `compose.yml` and `compose.tailscale.yml` (Tailscale 1.104.7, Docker Compose 5.8), with no port published; the serve config reached the sidecar with `${TS_CERT_DOMAIN}` intact for it to fill in; a request sent as Tailscale's HTTPS proxy sends it (from 127.0.0.1 in the shared network, with `PUBLIC_URL` https) signed in with a `Secure` cookie, and one from another Origin was refused; a made-up auth key was refused with `invalid key`, and the sidecar then restarts again and again. Never run: joining a real tailnet, the certificate, a phone opening the address, and Headscale. *To check:* follow [the test deployment](test-deployment.md) on the home server, and open both addresses from a phone ([OPS-2, OPS-3](spec/backups-and-operations.md#installing), [README](../README.md#reach-it)).
- **arm64.** The image builds for arm64 and was never run on one, nor its memory measured. *To check:* run it on a Raspberry Pi 4 or 5 and read `docker stats` at rest and during a backup ([OPS open question 4](spec/backups-and-operations.md#open-questions), [OPS-8](spec/backups-and-operations.md#installing)).
- **Releases.** The CI and release workflows are on the local branch `local/ci-workflow`, not on `main`, and no image has been published. *To do:* push those two files to `main`, tag a release, and make the package public ([README](../README.md#for-maintainers-releases)).

### Research notes

- **The research behind the ADRs** marks some facts unverified when written: Cloudflare libraries' compatibility, Gmail's behaviour for a self-hoster's OAuth client, MFCentral access and NSDL's DigiLocker details, INDmoney's registration and broker emails, India's Apple developer fee, and native sign-in behaviour. Nothing built rests on them beyond the items above. *To check:* only if a decision is reopened ([Cloudflare](../research/cloudflare-workers.md), [Gmail](../research/capture-email-ios-sms.md), [Indian investments](../research/indian-investments.md), [INDmoney](../research/indmoney.md), [US stocks](../research/us-stocks-fx.md), [iOS](../research/ios-distribution-push.md)).
