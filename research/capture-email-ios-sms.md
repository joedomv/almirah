# How can Almirah automatically receive bank emails and iOS SMS?

Research for issue #5. Checked 2026-11-26 against Google, Apple and Cloudflare first-party docs. Apple's current guide is for iOS 27.

**Answer**
- **Email:** use a Gmail filter that auto-forwards bank alerts to an address Almirah controls. On Cloudflare that is an Email Routing address on a Cloudflare-DNS domain, handled by an Email Worker. Each Member does this once in the Gmail web UI, and Almirah never holds Google credentials. The Gmail API (or IMAP via OAuth) works too, but every Gmail read scope is *restricted*. Self-hosting stays unverified (click-through warning, under 100 users), and the app must be published "In production", because "Testing" refresh tokens die after 7 days. IMAP with an app password works but is fragile and gives full mailbox access.
- **SMS:** iOS has no API that lets a third-party app read SMS. The realistic route is a Shortcuts personal automation on each iPhone: trigger "Message" with "Message Contains" (or Sender), set to "Run Immediately", running "Get Contents of URL" to POST the message to Almirah. Message has been allowed to run without confirmation since iOS 17. It is per device, needs one-time setup per phone, and filters on a single phrase per trigger.

## (a) Email

### Option A1: Gmail filter auto-forwarding to an Almirah address (recommended)

How it works:
- Gmail settings: "Add a forwarding address". "A verification message is sent to the forwarding email address", and forwarding only activates after the link in it is clicked. [Gmail Help: Automatically forward Gmail messages][g-fwd]
- To forward only some mail: "By default, automatic forwarding sends all your Gmail messages to the new address. To forward specific messages, turn off automatic forwarding and set up a filter." The filter action is "Forward it" to the verified address. [g-fwd]
- Full-account forwarding sends "all new messages … except for spam". [g-fwd] Filters apply only to mail that arrives after they are created, so past statements need a separate backfill (for example a one-off manual forward or Takeout import).

Receiving side on Cloudflare:
- Email Routing hands inbound mail to an Email Worker's `email()` handler. The Worker can read the raw MIME (`message.raw`) and headers, and can forward, reply or reject. [CF Email Workers][cf-ew]
- Inbound size limit is 25 MiB including attachments. Limits are 200 routing rules per domain and 200 verified destination addresses per account. [CF limits][cf-lim] Email Routing is "Available on Free and Paid plans". [CF Email Routing][cf-er]
- "You must be using Cloudflare DNS to use Email Service." Enabling it adds MX, SPF and DKIM records. [CF enable][cf-en] So Almirah needs a domain (or subdomain) on Cloudflare DNS.
- Verified destination addresses matter only when the Worker *forwards* onward. Processing in the Worker needs no verified destination. [cf-ew]
- Gmail's verification email arrives at the Almirah address, so the Worker must surface the confirmation link or code to the Member (for example by showing it in the app).

Home-server variant: run an SMTP receiver behind your own MX, or keep Cloudflare Email Routing in front and have the Worker POST to the home server. Either way you need a domain.

Assessment:
- **Setup effort (non-technical Member):** moderate, one time. In Gmail on the web they add a forwarding address, click a confirmation link (shown by Almirah), and create one filter per bank sender (or one filter with `from:(a OR b)`). The Gmail mobile app can't do this. Almirah can show the exact filter query to paste.
- **Reliability:** high and push-based, with no polling and no tokens to expire. Failure modes: the Member deletes the filter, a bank changes its sender address (the filter silently stops matching), or Gmail flags the mail as spam (spam is not forwarded).
- **Privacy:** best of the three. Almirah receives only the messages the filter matches, never has Google credentials, and cannot read the rest of the mailbox. Mail passes through Cloudflare's MTA in transit.

### Option A2: Gmail API with OAuth

- Every Gmail scope that can read messages is **restricted**: `gmail.readonly`, `gmail.metadata` (headers only) and `gmail.modify`. Only `gmail.labels` is non-sensitive. [Gmail API scopes][g-scopes] IMAP/POP/SMTP via XOAUTH2 uses `https://mail.google.com/`, also restricted. [XOAUTH2][g-xoauth] [Restricted scopes list][g-rlist]
- Publicly distributed apps using restricted scopes need verification plus "a security assessment from Google-empanelled security assessors", repeated "at least every 12 months". [Restricted scope verification][g-rsv]
- Exceptions that fit a self-hosted family app [Exceptions to verification][g-exc]:
  - **Personal mode:** "restricted exclusively to the creator's Google Account, do not require verification, and do not display the 'unverified app' warning screen". It is "a one-time selection", and the project "cannot be shared with other users". So each Member would need their own Cloud project.
  - **Fewer than 100 users:** apps can run unverified, but "users will be allowed to click through 'unverified app' warning screens". "The 100-user cap … is removed only after an app has been successfully verified." See also [Unverified apps][g-unv].
- **Token expiry trap:** an External app with publishing status "Testing" "is issued a refresh token expiring in 7 days" unless it uses only basic profile scopes. Refresh tokens are also revoked when "the user changed passwords and the refresh token contains Gmail scopes", or after six months unused. [Google OAuth 2.0 overview][g-oauth] A self-hoster must therefore publish the app "In production" (unverified) or use Personal mode per Member.
- **Setup effort:** high for the household admin (create a Google Cloud project, consent screen, OAuth client, enable the Gmail API, publish to production). Low for the Member after that, though they must click through a scary "Google hasn't verified this app" warning.
- **Reliability:** good, with polling or `users.watch` (which needs Pub/Sub). The token breaks when the Member changes their Google password.
- **Privacy:** worst for this use case. The token can read the whole mailbox, so a compromised Almirah server exposes every email, not just bank alerts.

### Option A3: IMAP with an app password

- Gmail IMAP is always on ("Starting January 2025 … IMAP access is always turned on in Gmail"). Google prefers "Sign in with Google" (OAuth), and "Gmail no longer supports third-party apps or devices which require you to share your Google username and password". [Gmail Help: IMAP in other clients][g-imap]
- App passwords: "can only be used with accounts that have 2-Step Verification turned on". They are unavailable with Advanced Protection, with security-key-only 2SV, and on work or school accounts. Google revokes them "when you change your Google Account password". Google says they "aren't recommended and are unnecessary in most cases". [Gmail Help: app passwords][g-app]
- **Setup effort:** low to moderate (turn on 2SV, generate a 16-character password, paste it into Almirah).
- **Reliability:** medium. Almirah must poll or use IMAP IDLE, which a Cloudflare Worker can't do natively, so this favours a home server. It breaks on password change, and Google is steadily deprecating the mechanism.
- **Privacy:** poor. The password gives full mailbox access and must be stored by Almirah.

## (b) SMS on iOS

### Option B1: Shortcuts personal automation, "Message" trigger (recommended, only practical route)

- Communication triggers include **Message**, with options **Sender** ("from any of the senders you've added") and **Message Contains** ("a message containing the phrase you've added"). "When you add multiple criteria … all criteria must be met." There is also an **Email** trigger (Sender, Subject Contains, Account, Recipient) for the Mail app. [Communication triggers][a-comm]
- **Runs without confirmation:** the iOS 17 guide lists Message among the triggers that can "run without asking you for confirmation". Only "Before I Commute" cannot. It also warns: "You also may need to set individual actions to run automatically." [Enable or disable a personal automation (iOS 17)][a-run17] The current guide still says "You can also edit a personal automation to run without asking" and that the default is a notification asking you to run it. [Intro to personal automation][a-intro] In the app the setting is "Run Immediately" (introduced in iOS 17), and the "Notify When Run" toggle can silence the banner. That UI wording comes from secondary sources, not Apple's docs. [Cassinelli][x-cass]
- **POST to a URL:** the "Get Contents of URL" action supports POST/PUT/PATCH with a Request Body of JSON, Form or File. [Request your first API][a-api] The shortcut passes the message text (Shortcut Input) and the sender as JSON, plus a per-Member secret header.
- **Per-device:** "Personal automation is specific to a device. The automation will be backed up to iCloud but will not sync to other devices." [a-intro] Each Member sets it up on their own iPhone.
- **Filtering limits:** Message Contains takes one phrase, and combined criteria are AND, not OR. Covering several banks or keywords (for example "debited" and "credited") needs several automations, or a broad phrase plus filtering on the server. Indian bank senders are alphanumeric headers (for example `XX-BANKNM`), which can't easily be picked as "Sender" unless saved as contacts. Keyword matching is the practical filter.
- **Setup effort:** moderate. About 10 taps per automation. Almirah can share an iCloud link to a ready-made shortcut that only needs the URL and token. The automation itself can't be imported and must be created by hand on each phone.
- **Reliability:** medium. It is push-based, but runs depend on the phone being on with a network connection. Failed POSTs are not retried, so Almirah should treat SMS capture as best-effort and reconcile against email or statements. We found no Apple doc on whether it fires while locked or in Low Power mode, so test it on the Members' phones.
- **Privacy:** good if the trigger phrase is narrow. Only matching messages leave the phone, sent straight to Almirah over HTTPS. A broad phrase leaks more, and OTP messages often contain words like "Rs" or "debited", so exclude OTPs on the server and never store them.

### Option B2: Message Filter app extension (IdentityLookup), not recommended

- A native app extension can classify SMS/MMS "from an unknown sender". It "doesn't work with messages from senders in a user's Contacts list or with iMessage". [SMS and MMS message filtering][a-ilf] Requests include `sender` and `messageBody`. [ILMessageFilterQueryRequest][a-ilq]
- It can defer to an associated server (Associated Domains plus `ILMessageFilterExtensionNetworkURL`). However, "the system handles all communication with your associated server; your Message Filter app extension can't access the network directly", and it "can't write data to containers shared with the containing app". [a-ilf] [Creating a message filter extension][a-ilc]
- In theory, the server deferral could carry bank SMS to Almirah's server. In practice it needs a native iOS app, an Apple Developer account, App Store or TestFlight distribution, and a misuse of a spam-filter API (we didn't confirm the server request format or whether the system calls the server for every message). Not worth it.

### Option B3: Forward SMS to a Mac, automate there, not recommended

- Text Message Forwarding mirrors SMS/MMS/RCS to a Mac signed in to the same Apple Account. [Apple: Forward text messages][a-fwd] macOS 26 Shortcuts adds personal automations, including message triggers ("When I get a message from Mum"). [What's new in Shortcuts 26][a-new26]
- This needs a Mac per Member's Apple Account, always on and logged in. That's heavier than B1 and not a fit for a Cloudflare or Linux home server.

### Not available

- No public iOS API lets a third-party app read the SMS inbox. (We found no Apple API for it, so this is an absence of evidence, consistent with IdentityLookup being limited to unknown-sender filtering.)

## Comparison

| Route | Setup for non-technical Member | Reliability | Privacy |
|---|---|---|---|
| A1 Gmail filter, then Almirah address | One-time, web Gmail, about 5 min | High (push, no tokens) | Best: only matched mail |
| A2 Gmail API OAuth | Admin heavy; Member clicks through unverified warning | Good; breaks on password change; 7-day expiry if left in Testing | Whole mailbox readable |
| A3 IMAP and app password | Low to moderate (needs 2SV) | Medium; polling; breaks on password change | Whole mailbox; stored password |
| B1 Shortcuts Message automation | Per phone, about 10 taps per phrase | Medium; no retry | Good with narrow phrase |
| B2 Message Filter extension | Requires shipping an iOS app | Unknown | Sends unknown-sender SMS to server |
| B3 Mac forwarding | Needs an always-on Mac per Member | Medium | Full SMS history on the Mac |

## Facts later decisions depend on

1. Email capture on Cloudflare requires a domain on Cloudflare DNS. The ingest endpoint is an Email Worker, with a 25 MiB message cap.
2. Almirah must show the Gmail forwarding-verification email or link to the Member.
3. Any Gmail API or IMAP-OAuth design puts Almirah in restricted-scope territory. It is fine unverified under 100 users if published "In production", and never left in "Testing" (7-day tokens).
4. SMS capture needs an authenticated HTTPS POST endpoint (per-Member token) that accepts `{text, sender, receivedAt}`. It must be idempotent and tolerate missed messages, since there are no retries.
5. Trigger phrases are single-phrase AND filters, so expect broad triggers plus server-side parsing and OTP dropping.

## Sources

[g-fwd]: https://support.google.com/mail/answer/10957
[g-scopes]: https://developers.google.com/workspace/gmail/api/auth/scopes
[g-xoauth]: https://developers.google.com/workspace/gmail/imap/xoauth2-protocol
[g-rlist]: https://support.google.com/cloud/answer/13464325
[g-rsv]: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
[g-exc]: https://support.google.com/cloud/answer/13464323
[g-unv]: https://support.google.com/cloud/answer/7454865
[g-oauth]: https://developers.google.com/identity/protocols/oauth2
[g-imap]: https://support.google.com/mail/answer/7126229
[g-app]: https://support.google.com/mail/answer/185833
[cf-ew]: https://developers.cloudflare.com/email-routing/email-workers/
[cf-lim]: https://developers.cloudflare.com/email-routing/limits/
[cf-er]: https://developers.cloudflare.com/email-routing/
[cf-en]: https://developers.cloudflare.com/email-routing/get-started/enable-email-routing/
[a-comm]: https://support.apple.com/en-us/guide/shortcuts/communication-triggers-apdd711f9dff/9.0/ios/26
[a-run17]: https://support.apple.com/en-us/guide/shortcuts/apd602971e63/7.0/ios/17.0
[a-intro]: https://support.apple.com/en-ca/guide/shortcuts/apd690170742/9.0/ios/26
[a-api]: https://support.apple.com/guide/shortcuts/apd58d46713f/ios
[a-ilf]: https://developer.apple.com/documentation/identitylookup/sms-and-mms-message-filtering
[a-ilq]: https://developer.apple.com/documentation/identitylookup/ilmessagefilterqueryrequest
[a-ilc]: https://developer.apple.com/documentation/identitylookup/creating-a-message-filter-app-extension
[a-fwd]: https://support.apple.com/102545
[a-new26]: https://support.apple.com/en-gb/125148
[x-cass]: https://matthewcassinelli.com/automations-run-immediately-shortcuts-notifications/ (secondary source; used only for the in-app UI wording)

- Gmail Help, Automatically forward Gmail messages: https://support.google.com/mail/answer/10957
- Gmail API scopes: https://developers.google.com/workspace/gmail/api/auth/scopes
- Gmail XOAUTH2 protocol: https://developers.google.com/workspace/gmail/imap/xoauth2-protocol
- Google Cloud, Restricted scopes: https://support.google.com/cloud/answer/13464325
- Google, Restricted scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- Google Cloud, Exceptions to verification requirements: https://support.google.com/cloud/answer/13464323
- Google Cloud, Unverified apps: https://support.google.com/cloud/answer/7454865
- Google, Using OAuth 2.0 (refresh token expiration): https://developers.google.com/identity/protocols/oauth2
- Gmail Help, Add Gmail to another email client (IMAP): https://support.google.com/mail/answer/7126229
- Gmail Help, Sign in with app passwords: https://support.google.com/mail/answer/185833
- Cloudflare Email Workers: https://developers.cloudflare.com/email-routing/email-workers/
- Cloudflare Email Routing limits: https://developers.cloudflare.com/email-routing/limits/
- Cloudflare Email Routing overview: https://developers.cloudflare.com/email-routing/
- Cloudflare, Enable Email Routing: https://developers.cloudflare.com/email-routing/get-started/enable-email-routing/
- Apple Shortcuts, Communication triggers: https://support.apple.com/en-us/guide/shortcuts/communication-triggers-apdd711f9dff/9.0/ios/26
- Apple Shortcuts, Enable or disable a personal automation (iOS 17): https://support.apple.com/en-us/guide/shortcuts/apd602971e63/7.0/ios/17.0
- Apple Shortcuts, Intro to personal automation: https://support.apple.com/en-ca/guide/shortcuts/apd690170742/9.0/ios/26
- Apple Shortcuts, Request your first API: https://support.apple.com/guide/shortcuts/apd58d46713f/ios
- Apple Developer, SMS and MMS message filtering: https://developer.apple.com/documentation/identitylookup/sms-and-mms-message-filtering
- Apple Developer, ILMessageFilterQueryRequest: https://developer.apple.com/documentation/identitylookup/ilmessagefilterqueryrequest
- Apple Developer, Creating a message filter app extension: https://developer.apple.com/documentation/identitylookup/creating-a-message-filter-app-extension
- Apple Support, Forward text messages from your iPhone: https://support.apple.com/102545
- Apple Support, What's new in Shortcuts 26: https://support.apple.com/en-gb/125148
- Matthew Cassinelli (secondary), Automations run immediately: https://matthewcassinelli.com/automations-run-immediately-shortcuts-notifications/
