# How do self-hosters get the Almirah iOS app, and how does it get push notifications?

Researched 2026-11-30 for issue #27, against Apple developer docs, the App Review Guidelines, Expo docs, the projects' own docs and repos, and the App Store lookup API.

**Answer:** Comparable projects (Immich, Home Assistant, Jellyfin, Swift Paperless, ntfy) ship one free public App Store app that asks for a server URL, plus TestFlight for betas. All of them pay 99 USD a year for the Apple Developer Program, keep a reachable server or demo login for App Review, and, if they offer push, **run a push relay themselves** (Home Assistant and ntfy), because the APNs key belongs to the publisher's team and can't be given to every self-hoster.
- **(a) The author's family:** join the Developer Program, install the Expo app by ad hoc (EAS internal distribution) or TestFlight internal testing, and remind people about Bills with **local notifications the app schedules itself**. If push is wanted later, the family server can hold the family's own APNs key, because publisher and operator are the same person.
- **(b) Strangers who self-host, in v1:** use the Expo **web build installed to the Home Screen**, with **standard Web Push sent from their own server**. That needs no Apple account, no App Review and no relay. A public App Store app waits until a demo server, in-app account deletion and a push relay exist.

## 1. How comparable projects ship iOS apps

The App Store data comes from the iTunes lookup/search API (India storefront), checked 2026-11-30.

| Project | iOS app (publisher, price) | Distribution | Server setup | Push from a self-hosted server |
|---|---|---|---|---|
| Immich | "Immich", FUTO Holdings, Inc., free | App Store [immich-docs] | User enters the server endpoint URL [immich-docs] | None documented |
| Home Assistant | "Home Assistant", Nabu Casa, Inc, free | App Store | Server URL, plus internal URL and SSIDs | **Relay run by the publisher.** The HA server POSTs to a `push_url` run by the HA team, which sends through Firebase Cloud Messaging to APNs. The limit is 500 a day per device. No notification content is stored, but content is not encrypted from Firebase. A WebSocket "local push" works only on internal URLs or listed SSIDs. [ha-api] [ha-details] [ha-local] |
| Jellyfin | "Swiftfin" (native) and "Jellyfin Mobile" (bundle `org.jellyfin.expo`, **an Expo app**), both published by Anthony Lavado (an individual), free | App Store + TestFlight [swiftfin] | Server URL | None documented |
| Paperless-ngx | "Swift Paperless", Paul Gessinger (an individual), free, MIT | App Store + TestFlight [swift-paperless] | Server URL | None documented |
| ntfy | "ntfy", Philipp Heckel (an individual), free | App Store | Server URL | **Relay run by the publisher.** A self-hosted server forwards a `poll_request` to `upstream-base-url` (default `https://ntfy.sh`). It sends only the message ID and a SHA-256 of the topic URL, and the notification reads just "New message". ntfy.sh sends it on through Firebase and APNs, and the app then fetches the real message from your server. Without upstream, "delivery can take hours". [ntfy-config] |

Pattern: one publisher account, one free App Store listing, a server URL typed in at login, and TestFlight for betas. Nobody asks users to build the app themselves. Push from self-hosted servers always goes through a relay the publisher runs.

## 2. Apple's costs and rules

**Developer Program**
- 99 USD a year (Enterprise is 299 USD), billed in local currency at enrollment. [apple-enroll]
- India: "Enrollment in India is only available through the Apple Developer app." [apple-enroll-support] Third-party pages put the fee at about ₹8,700 a year. Not verified on an Apple page.
- An individual needs an Apple Account with 2FA and must be of legal age. Their **personal legal name is shown as the seller**. An organization needs a D-U-N-S number, a legal entity and a website. [apple-enroll]

**Free Apple Account (Personal Team)**
- No App Store, TestFlight or certificates. [apple-memberships]
- Apple's capability table gives the free tier **no Push Notifications, no Associated Domains and no Time Sensitive notifications**. Background Modes are allowed. [apple-caps]
- Apps installed this way expire after **7 days**, with at most 3 apps per device, and can't be shared with other people. [expo-free-paid] (This is from Expo's blog. Apple's own pages don't state the 7-day rule.)
- Expo cloud builds can't sign for a free account. [expo-free-paid]
- **Verdict: not usable for a family app.**

**TestFlight** [apple-tf]
- Up to 100 internal testers. They must be App Store Connect users on your team.
- Up to 10,000 external testers, invited by email or a public link.
- The first build sent to external testers needs App Review.
- **Builds expire after 90 days**, so you must re-upload at least once a quarter.

**Ad hoc (EAS internal distribution)** [expo-internal]
- Paid account required. Each device's UDID has to be registered.
- At most 100 iPhones a year. Adding a device means rebuilding or re-signing.
- No App Review.

**Unlisted App Store distribution** [apple-unlisted]
- The app is only reachable by direct link and still goes through full App Review.
- Apple names audiences like employees, partners and study participants. It would be an unusual request for a public self-host app.

**App Review rules that bite a self-hosted login app** [apple-guidelines]
- **2.1(a):** "include demo account info (and turn on your back-end service!) if your app includes a login". A built-in demo mode is allowed "with prior approval by Apple". So the publisher must run a public, always-on demo Almirah, or build a demo mode.
- **2.2:** betas belong in TestFlight, not the App Store.
- **5.1.1(v):** "If your app supports account creation, you must also offer account deletion within the app." Almirah invites create accounts, so the app needs a delete-my-login flow, not just the "Member leaves" flow run by someone else.
- **4.5.4:** push must "not be required for the app to function, and should not be used to send sensitive personal or confidential information". So pushes should be generic ("A Bill is due"), not "HDFC card ₹42,310 due".
- **EU (Digital Services Act):** you must declare whether you are a trader. An individual trader's address, phone and email are shown on EU product pages. Non-traders can still distribute. [apple-dsa]

**Expo build costs**
- The free plan includes 15 iOS cloud builds a month (low-priority queue) and Submit. [expo-pricing]
- `eas build --local` runs on macOS with Xcode, fastlane and CocoaPods, and still needs an Expo login. [expo-local]

## 3. How a self-hosted server can send iOS notifications

| Path | Needs | Who holds the secret | Payload privacy | Fits (a) family | Fits (b) strangers |
|---|---|---|---|---|---|
| **Direct APNs** (token auth, `.p8` key) | A paid account. The key is issued to one **Team ID**. | Whoever holds the key can push to every device of that team's apps (team-scoped key), or to chosen topics (topic-specific key). [apple-apns] | Apple only | **Yes.** The author is both publisher and operator. | **No.** The publisher's key can't go into every stranger's container, and the repo is public. |
| **Expo Push Service** (`exp.host`) | APNs key uploaded to the publisher's Expo project. Free, 600 a second per project. Unauthenticated by default, with an optional access token. [expo-send] [expo-faq] | The publisher's Expo project. Without the access token, anyone holding a device's Expo push token can push to it. Giving strangers the token is the same as giving them the key. | Expo + Apple | Yes (simplest HTTP POST) | Only behind a publisher relay |
| **Relay run by the publisher** (Home Assistant model) | The publisher runs a service for the life of the app, with rate limits (HA uses 500 a day per device). [ha-api] | The publisher | The relay sees the content unless the payload is reduced to an ID like ntfy's | Overkill | **The only native-app route**, and an ongoing service to run |
| **ntfy iOS app** + ntfy (self-hosted with ntfy.sh upstream, or ntfy.sh directly) | Nothing from Apple. The user installs the ntfy app and subscribes to a topic. [ntfy-config] | ntfy.sh (Heckel) | With a self-hosted ntfy, upstream sees only the message ID and topic hash. The phone must reach the ntfy server (Tailscale on) to show the text. | Works, but a second app | Works today with no Almirah publisher infra, but clunky |
| **Web Push to a Home Screen web app** | iOS 16.4+, added to the Home Screen, manifest `display: standalone`, permission asked on a user tap. "You don't need to join the Apple Developer Program." The server needs a VAPID key pair and RFC 8030 sending, and must be allowed to reach `*.push.apple.com`. [apple-webpush] [webkit-webpush] | **Each family's own server** (its own VAPID key) | Encrypted to the browser (RFC 8291). Apple relays it but can't read it. | Possible | **Yes. No publisher infra at all.** |
| **None** (local notifications + background refresh) | No Apple Program needed for local notifications themselves [expo-notif] | Nobody | Stays on the device | **Yes, for Bill due dates** | Yes |

## 4. What works with no push at all

**Local notifications**
- `expo-notifications` schedules local notifications with date or calendar triggers. They don't need push credentials. [expo-notif]
- iOS keeps only the **soonest-firing 64** scheduled notifications per app and discards the rest. A repeating notification counts as one. [apple-uilocal] (This comes from the deprecated `UILocalNotification` page. Apple forum threads say the limit still applies to `UNNotificationRequest`.)
- That covers a family's Bills easily: schedule the next Cycle per Bill, and reschedule on each sync.

**Background refresh**
- `expo-background-task` uses `BGTaskScheduler`, and "the system decides" when it runs, based on battery, network and usage. It **stops if the user force-quits the app**, and isn't available in the simulator. [expo-bgtask]
- Use it only to top up the schedule opportunistically. With Tailscale, a background run also needs the VPN to be up.

**What local notifications can't do**
- Anything the server learns while the app is closed: a new captured transaction, a Review that needs attention, a Bill marked paid on another phone.
- A stale notification ("Bill due") can fire for a Cycle that is already paid, until the app next syncs.

## 5. A finding outside the question: native passkeys on a tailnet-only domain

- The native app needs the Associated Domains entitlement (not on free accounts [apple-caps]), and the domain is fixed at build time.
- Since iOS 14, devices fetch `apple-app-site-association` from **Apple's CDN**, not from your server. Private servers can only bypass the CDN in `developer` mode (development-signed builds only) or `managed` mode (MDM). [apple-assoc] [apple-assoc-ent]
- So **an App Store or TestFlight build can't use passkeys against a `*.ts.net` host that only the tailnet can reach.** The password fallback in ADR 0004 still works.
- The Home Screen web app uses Safari's WebAuthn directly and isn't affected.
- (Not verified: whether `ASWebAuthenticationSession` gets around this in the native app.)

## 6. Recommendation for v1

**(a) The author's family**
- Pay for the Developer Program (99 USD, about ₹8,700 a year).
- Build with EAS (the free tier is enough) and install by **ad hoc internal distribution** to the family's registered iPhones. That means no review and no 90-day expiry. TestFlight internal testing works if you'd rather add the family as App Store Connect users.
- Notifications: **local notifications for upcoming Bill Cycles**, rescheduled whenever the app syncs, plus a best-effort background task. No push in v1.
- When server-originated alerts are needed, the family server sends **directly to APNs with the author's own `.p8` key**, kept in the container's secrets and never in the repo. Expo Push is the lazier alternative if a third party in the path is acceptable.

**(b) Strangers who self-host**
- v1 is the **web app installed to the Home Screen**. It is already served at `/` with full parity (ADR 0004).
- Notifications are **Web Push sent from their own server**, with a VAPID key generated at first run, plus the same in-app reminders.
- They need no Apple account, no App Store, no relay, and their data never touches the publisher.
- Defer a public App Store app until the publisher is ready to: keep a public demo server up for App Review (2.1), ship in-app account deletion (5.1.1(v)), decide trader status for the EU, and run a push relay (the HA or ntfy model, ideally ID-only payloads like ntfy's).
- Document "build it yourself with your own Apple account" as the route for power users. Each one then holds their own APNs key and pays their own 99 USD.

## Facts later decisions depend on

- A free Apple account can't use push or Associated Domains, and its installs expire after 7 days. Every native-app path costs 99 USD a year for somebody. [apple-caps] [expo-free-paid]
- An APNs key belongs to the publisher's Team ID, and one connection can't serve several teams. Self-hosters can only get native push through a relay the publisher runs, or by building the app under their own team. [apple-apns]
- Expo Push is free, but unauthenticated by default, and tied to the publisher's Expo project. [expo-send] [expo-faq]
- Web Push to Home Screen web apps (iOS 16.4+) needs no Developer Program and runs from each family's own server. [apple-webpush] [webkit-webpush]
- App Review needs a working demo login and live backend (2.1), in-app account deletion when the app creates accounts (5.1.1(v)), and non-sensitive push content (4.5.4). [apple-guidelines]
- TestFlight builds expire after 90 days. Ad hoc is capped at 100 iPhones a year and needs UDIDs. [apple-tf] [expo-internal]
- Local notifications are capped at the 64 soonest per app. Background tasks run only when iOS chooses, and not at all after a force-quit. [apple-uilocal] [expo-bgtask]
- Native-app passkeys need the domain in the build and Apple's CDN able to reach it, so not a tailnet-only `*.ts.net` host in App Store or TestFlight builds. [apple-assoc-ent]
- Developer Program enrollment from India is only through the Apple Developer app. An individual seller's legal name is shown publicly. [apple-enroll-support] [apple-enroll]

## Sources (all checked 2026-11-30)

[apple-guidelines]: https://developer.apple.com/app-store/review/guidelines/
[apple-enroll]: https://developer.apple.com/help/account/membership/program-enrollment/
[apple-enroll-support]: https://developer.apple.com/support/enrollment/
[apple-memberships]: https://developer.apple.com/support/compare-memberships/
[apple-caps]: https://developer.apple.com/help/account/reference/supported-capabilities-ios
[apple-tf]: https://developer.apple.com/help/app-store-connect/test-a-beta-version/testflight-overview/
[apple-unlisted]: https://developer.apple.com/support/unlisted-app-distribution/
[apple-dsa]: https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/
[apple-apns]: https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns
[apple-webpush]: https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers
[apple-uilocal]: https://developer.apple.com/documentation/uikit/uilocalnotification
[apple-assoc]: https://developer.apple.com/documentation/xcode/supporting-associated-domains
[apple-assoc-ent]: https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.associated-domains
[webkit-webpush]: https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/
[expo-send]: https://docs.expo.dev/push-notifications/sending-notifications/
[expo-faq]: https://docs.expo.dev/push-notifications/faq/
[expo-notif]: https://docs.expo.dev/versions/latest/sdk/notifications/
[expo-bgtask]: https://docs.expo.dev/versions/latest/sdk/background-task/
[expo-internal]: https://docs.expo.dev/build/internal-distribution/
[expo-local]: https://docs.expo.dev/build-reference/local-builds/
[expo-pricing]: https://expo.dev/pricing
[expo-free-paid]: https://expo.dev/blog/apple-developer-program-explained-free-vs-paid (Expo's blog, 2026-11-02; used for the free-account limits Apple doesn't spell out)
[ha-api]: https://contributors.home-assistant.io/companion/mobile-app-api/notifications/
[ha-details]: https://companion.home-assistant.io/docs/notifications/notification-details
[ha-local]: https://companion.home-assistant.io/docs/notifications/notification-local/
[ntfy-config]: https://docs.ntfy.sh/config/
[immich-docs]: https://docs.immich.app/features/mobile-app/
[swiftfin]: https://github.com/jellyfin/Swiftfin
[swift-paperless]: https://github.com/paulgessinger/swift-paperless
- App Store listings: https://itunes.apple.com/lookup and https://itunes.apple.com/search (country=in), for the Immich, Home Assistant, Swiftfin, Jellyfin Mobile, Swift Paperless and ntfy publishers and prices
