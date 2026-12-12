# Spec: App shell and onboarding

**Status:** approved by the owner on 2026-12-09. Decisions come from [ADR 0011](../adr/0011-app-shell-and-navigation.md), [ADR 0012](../adr/0012-onboarding.md), [ADR 0009](../adr/0009-areas-and-the-shared-core.md) and [ADR 0010](../adr/0010-packaging-and-remote-access.md).

## Purpose

Give the family one app, on iOS and the web, that stays the same shape as Areas are added, and that takes a new Member from sign-in to a useful Almirah without typing their finances in.

## Scope

- **In:** connecting the app to a server, navigation, Home, Notifications, Manage, how Private looks, the offline cache, the onboarding checklist.
- **Out:** each Area's own screens (see the Finance specs), sign-in itself (see *Household and sign-in*).

## Requirements

### One app, two targets

- **APP-1** One Expo codebase builds the iOS app and the web app. The web app does everything the iOS app does.
- **APP-2** The server serves the web app at `/`. The iOS app is told its server by scanning a setup or invite QR code, or by typing the address.
- **APP-3** All calls to the server go through one transport module in the client.
- **APP-4** The app only talks to its server over HTTPS, apart from `localhost` during development.

### Navigation

- **APP-5** The bottom bar has four fixed items: Home, Ask, Notifications, Manage. On a wide screen they form a sidebar.
- **APP-6** No Area adds an item to the bar. An Area is entered from its card on Home.
- **APP-7** Inside an Area, a link leads back to Home.

### Home

- **APP-8** Home shows scope chips: Almirah, then each Person the Viewer can see anything of. The chosen scope applies to every card. (Built so far, #44: the chips, and the Finance card's net worth and spending, filtered to the chosen Person's Accounts and Spender.) (Final review: the first chip was called Household; it says Almirah, the glossary's word, as Ask's scope does.)
- **APP-9** Home shows one summary card for each registered Area. In v1 that is the Finance card: net worth, spending this month, and Bills due.
- **APP-10** A total or list that leaves out something the Viewer cannot see is labelled "As visible to you". A Limited Member's are always labelled, so the label never tells them whether anyone else has a record. (Final review: Home's Bills-due count too; `GET /api/finance/bills` answers `asVisibleToYou`.)

### Notifications

- **APP-11** Notifications lists two groups: "Needs you" (items each Area raises, such as an overdue Cycle) and Review (Captures that need a decision).
- **APP-12** A Member sees only items meant for them, or about records they can see.
- **APP-13** The Notifications item on the bar carries a badge with the count.
- **APP-14** Each item opens its own view, supplied by the Area that raised it, where the Member acts on it.

### Manage

- **APP-15** Manage lists: Get started, People, Accounts, Sources, Documents, Categories, AI models, Backups, Devices and sign-in, and Status. (Final review: there is no Areas section in v1; Finance is the only Area, compiled in, and has nothing to turn on or off. One arrives with a second Area.) A Limited Member sees only the sections they can use: Get started, Accounts, Sources, Documents, and Devices and sign-in.

### Private

- **APP-16** A Private record shows a lock mark wherever it appears.
- **APP-17** The control that sets Private shows the sentence from HH-26.

### What an Area gives the shell

- **APP-18** An Area registers: a summary card; its "needs you" items; its rows for a Person; a view for each kind of Review item it raises; its screens. (Built as, final review: Home shows one card for each Area in `apps/client/areas/index.ts`, the list of compiled-in Areas, so a second Area adds its card there and Home is not edited. Its "needs you" items, Review views and screens are its own components, wired into the route files under `apps/client/app/`; nothing under `core/` names an Area. No screen in v1 shows an Area's rows for a Person, so Finance gives none.)

### Offline

- **APP-19** The app keeps a read-only copy of what it last loaded, and shows it when the server cannot be reached, with a "last updated" time. (Built in #63: the Offline copy is the last answer to each kept read, kept by the client's transport module, nothing more: no second data model, nothing fetched ahead but pinned Documents. The kept reads are named in one list (`KEPT_READS`): who is signed in, the Review count, the Get started card, Documents, and the Finance reads (Accounts, Transactions, spending, net worth, Bills, Categories, Payees). Ask, Review item details, Status, Backups, Sources, People and anything for Full Members only are never kept, and a test fails for a GET route on neither list. The copy belongs to one server and one Member: both are stored with it and checked on every read, and a mismatch erases it; nothing is served until the session's Member is known (on iOS, remembered in the Keychain beside the session). "Cannot be reached" is a network failure, or no whole answer in 15 seconds (2 minutes for a Document's file); only the server's own answer counts, JSON or a 204 or a Document's file, so a captive portal's page is the server not reached. A 403, 404 or 5xx is shown as the server said it, never from the copy; a 4xx to a kept read removes what was kept for it. Any failure makes the app offline, whether or not the copy held an answer; only the server answering who is signed in ends it ("Try again"), and every signed-in screen then loads afresh, as the copy starts afresh since what was kept may no longer be the Viewer's to see. The copy expires 7 days after the last contact by the device's clock, or at once when that clock reads earlier than at the last contact; the same check gates showing it, also on a screen already showing it, and opening a kept Document. So changes made on the server (a revoked device, an Account made Private) reach this device when it next connects, or after 7 days at the latest; the offline notice says so, with "Offline. Last updated <the oldest answer shown since>".)
- **APP-20** Offline, anything that changes data is disabled. Nothing is queued to send later. (On a signed-in screen every button and switch that changes data is disabled, with the reason as its VoiceOver hint and in the notice; opening a Document, moving between months, and signing out still work. The transport itself refuses every change while offline, uploads included, before sending it.)
- **APP-21** A Member can pin a Document. Pinned Documents, and the 20 most recently opened, are kept on the device. (A pin is the Member's own, on the server, so each of their devices keeps it; reading the list deletes the Member's pins on Documents they no longer see, so a pin never comes back with a Document shared again. The list gives each Document's SHA-256 and size. Pinned and recent files share 200 MB on a device, pins first; when that is reached, Documents says so in words. Each time the server is reached, the device first lets go of every file the fresh list no longer wants, then fetches pinned ones it lacks. A Document shows "Kept on this device" only while its file is there and its SHA-256 matches, else, if pinned, "Will be kept when this device is next online"; offline it opens only then. Opening it either way counts as recently opened.)
- **APP-22** Signing out, or a revoked session, deletes the device's copy. (A session ends on the device in one way, for a 401 (a revoked device, a Member who left, a lost session), leaving, signing out, and another tab of the same browser signing out or in: everything started before is dropped, the copy and kept Documents are erased, and the signed-in screens are taken down. Pointing the app at another server erases them too. Signing out with the server unreachable still erases them, then says so in words, and that the session still exists on the server: on iOS until this device next connects, when the app ends it there before anything else, or the Member signs this device out under Devices and sign-in from another device; on the web, that closing the tab does not end it and to sign out again when online. Where the copy is kept, and what protects it there: ADR 0007.)

### Accessibility

- **APP-23** Every control has a label for screen readers. Text follows the device's text size setting. Colour is never the only sign of a state: a status always has words or an icon too.

### Onboarding

- **APP-24** After the first Member signs in, Home shows a "Get started" card with these steps: set up backups; invite the other Member; add Dependents and their Guardians; connect Gmail; confirm Tracked senders; confirm Accounts; PDF passwords; load history; connect INDmoney. (Built in #55.) Each step links to the screen that does it, and its state (done, to do, skipped) is worked out from records that already exist, on every read: backups from the target and "later" (the Almirah's own fact); invite, when another Member has joined; Dependents, when a Dependent (a Person who is no Member) has a Guardian; Gmail, the Member's own connection; Tracked senders, when any sender is Tracked; Accounts, whenever no Proposed Account is held for the Member, so a new proposal makes it "to do" again; PDF passwords, when none of the Member's own Documents is locked; history, when no backfill of their current Gmail connection is queued and none failed for good. A step's counts are only ever the Member's own, and the card reads every record through the Member's scope and no other Member's jobs. Only a Member's skips and dismissal are kept; a skip or its undo changes that one step. A Limited Member's card has only what they can do: connect Gmail, confirm Accounts, PDF passwords and load history. The INDmoney step arrives with INDmoney (#59) and is not shown before. (Built, #59: last on every Member's card, a Limited Member's too, since they may connect their own (HH-30); done while their own connection is connected.)
- **APP-25** Steps can be done in any order or skipped, except backups. The card goes when every step is done or skipped, or the Member dismisses it. It can be reopened from Manage → Get started, which always shows the checklist.
- **APP-26** Before any Source can be connected, a Full Member must choose a backup target and confirm they saved the backup password. Choosing "later" is allowed, and leaves a warning on Home until it is done. The warning is shown to Full Members, who can act on it. Until then, connecting Gmail and uploading a Document (a Source too) are refused, before anything is kept, with a message pointing to Manage → Backups. Sources shows that message, with a link to Backups for a Full Member and "ask a Full Member" for a Limited Member. (Final review, privacy 9.) The last backup target can be removed only together with choosing "later" (or after another is added): Manage → Backups offers "Remove <target> and set up backups later". If backups are neither set up nor put off, Sources import nothing (no Gmail fetch, no INDmoney check; a backfill waits and is retried) and Manage → Sources says why and where to fix it.
- **APP-27** An invited Member's card starts at "connect Gmail".
- **APP-28** After Gmail connects, the Almirah lists the built-in senders it found mail from, with a count and the earliest date, for the Member to confirm. (In Manage → Sources, for Full Members, who alone change the Tracked senders (CAP-33): the Member's own inbox is searched when they open it, and nothing is kept.) (Final review, health 8.) The search is made by a job, `sender-found`, when Gmail is connected and then once a day, and its result kept for that Member alone (`sender_found`, migration 0043): opening Manage → Sources asks Gmail nothing.
- **APP-29** It then lists proposed Accounts, each with its email count, for the Member to name and to set Owner and Private.
- **APP-30** Loading history runs in the background and shows progress as a count of messages handled. (On the "load history" step: the messages the Member's Gmail connection has handled since it was made. A backfill that fails for good is said as such, not as loaded; connecting Gmail again starts over.)
- **APP-31** Before any data exists, Home shows the "Get started" card and a Finance card that says "Connect Gmail to begin". No sample data is shown. (The Finance card shows no figure until the Viewer sees an Account; with nothing spent, Spending says "nothing" rather than a zero.)
- **APP-32** Each Account shows the date of its last alert email. An Account with statement rows but no alert for 30 days shows a warning that alerts may not be reaching this inbox. (An alert is a Capture of the Account, behind its Transactions or waiting in duplicate Review on it, that came from no Document, and its date is the day that alert itself gave, even when it joined an earlier Transaction; a statement row is one whose Capture came from a Document, which #48 writes. The warning shows from the 30th day after the last alert.) A Proposed Account's email count (APP-29) counts the same alert Captures.

## Data

| Table | Holds | Visibility |
|---|---|---|
| `onboarding` | Member, the steps they skipped, dismissed or not. Each step's state is worked out on read, not stored | held for that Member alone; goes when they leave |
| `notification_item` | Area, kind, the record it is about, for which Member, state ("Needs you" items; not built yet) | to its Member, and only if they can see the record |
| `review_item` | kind (starting with the Area's name, such as `finance.duplicate`), the Capture it is about, the Member it is meant for (none: anyone who sees the Capture). Deleted when decided or dismissed | held for its Member, and only while they can see its Capture. As ADR 0003 says, a Finance item about a confirmed Account is for its Owner, or for any Full Member when the Almirah owns it; one about a proposed Account, or a Capture on no Account yet, for the inbox's Member (built in #43) |
| `pinned_document` | Member, Document (built in #63) | held for that Member alone, while they see the Document; goes with the Document |

## API

| Endpoint | Does |
|---|---|
| `GET /api/home?scope=…` | The cards for a scope |
| `GET /api/notifications`, `PATCH /:id` | "Needs you" items, and marking one done or dismissed |
| `GET /api/review` | The Viewer's own Review items (`id`, `kind`), for Notifications and the badge on the bar |
| `DELETE /api/review/:id` | Dismisses an item: its Capture is kept with status `ignored`. The Area's own route decides it (APP-14) |
| `GET /api/onboarding`, `PATCH` | The Member's own checklist: `{ show, dismissed, steps: [{ key, title, href, state, detail }] }`. `PATCH` takes one change: `{ dismissed }`, `{ skip }` or `{ unskip }`, a step key (400 for skipping backups) |
| `GET /api/sources/gmail/found` | APP-28: the built-in senders not yet Tracked that the Full Member's own Gmail has mail from, each with `count` and `earliest` |
| `PUT /api/documents/:id/pin`, `DELETE` | Pin and unpin, for the Viewer alone (204; 404 for a Document they do not see). `GET /api/documents` says `pinned`, `hash` (SHA-256) and `size` for each, and deletes the Viewer's pins on Documents they no longer see |

## Screens

Home; Ask; Notifications; Manage and its sections; the "Get started" card and each step; the Finance Area's screens, defined in the Finance specs.

## Acceptance

1. With Finance as the only Area, the bar has four items and Home has one card. Registering a second Area in a test adds a card and leaves the bar unchanged. (Checked by `core/shell/home.test.tsx`: Home given two made-up Areas shows both cards, each for the chosen Person. The bar is fixed in `core/shell/Bar.tsx` and names no Area.)
2. Choosing a Person chip changes every card on Home to that Person's scope.
3. A Review item about Member A's proposed Account is absent from Member B's Notifications.
4. With the server unreachable, the last loaded Home and a pinned Document open, and every editing control is disabled.
5. After sign-out, the device holds no copy of the Almirah's data.
6. Connecting Gmail before choosing a backup target or "later" is refused.
7. After choosing "later", Home shows the backup warning until a target is set.
8. A fresh Almirah shows no sample data anywhere.
9. Every screen passes an automated accessibility check, and the whole flow can be done with VoiceOver. (Built as, final review: no general scan runs over every screen. What runs is smaller: the sign-in screens, Accounts, People, Devices and sign-in, and the AI provider keys are checked for a screen-reader label on every text box and button; the screen tests find each control by its role and name, so an unlabelled one there fails; and each screen's states are checked to be said in words (APP-23). A screen with none of these can hold an unlabelled control and still pass. VoiceOver has not been tried on a phone: see `docs/OWNER-DECISIONS.md`.)
10. The web app, at a width of 1,200 px, shows the four items as a sidebar.

## Open questions

1. **The offline copy's size.** APP-19 keeps "what it last loaded". Should it also fetch the last 90 days of Transactions ahead of time, so they are there offline even if never opened? (#63: not in v1. Nothing is fetched ahead but pinned Documents; `GET /api/sync` was dropped.)
2. **Web Push** for the Home Screen web app on iOS needs checking on a real device. (#52: not built in v1, decided in build, owner to confirm; see CAT-28 and ADR 0010.)
3. **The Finance card's three figures** in APP-9 are a first choice, to be judged once real data is on screen.
