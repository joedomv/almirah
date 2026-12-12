---
status: accepted
---

# Sign-in, first run, and enforcing Private in one data-access layer

A family Almirah has a few Members. The risk worth designing against is one Member's Private records leaking to another, through a screen, a total or the AI. A second risk is a stranger claiming a freshly started server. Remote access stays outside the app: the household uses Tailscale, and Headscale is a drop-in later.

## Decision

- **Sign-in:**
  - A password, with an optional passkey and TOTP. The password is the fallback that always works, because passkeys are bound to the server's domain.
  - Built on better-auth, stored in SQLite via Kysely.
  - Each device gets a long-lived session in the iOS Keychain. Devices are listed in settings and revocable one by one.
- **Two roles** (amended 2026-12-08; the first version made all Members equal):
  - A **Full Member** sees every record that isn't Private and can change everything the Almirah shares: People, invites, Sources, Categories, backups, AI models. Full Members are equal to each other.
  - A **Limited Member** (a child or a parent with a login) sees only the records they own, and manages only their own things: their Gmail, their Accounts, their Review items, Ask over their own records.
  - A Full Member sets the role when inviting, and can raise a Limited Member to Full. A Full Member's role can be lowered only by that Member. There is always at least one Full Member.
  - Roles and their checks are in the code from the start. Permissions added later are how leaks happen.
- **First run:**
  - While no Member exists, the server renders a `/setup` page itself (not part of the Expo app). The page shows nothing until the visitor enters the setup password. Then it shows a QR code that carries the server URL and a pairing token. The iOS app scans it, or setup completes in the browser. (Amended 2026-12-09, see below.)
  - Protection, in layers:
    1. **The setup password is the real lock:** the operator sets it in `.env` (at least 12 characters, never the `.env.example` value), or the server generates a 128-bit code and prints it in its logs. Five wrong tries lock setup for 15 minutes.
    2. **The pairing token is short-lived:** it works once and expires after 5 minutes, so a QR code photographed later is useless.
    3. **Short window:** setup mode closes 30 minutes after the container starts. Restarting reopens it.
    4. **Closed for good:** `/setup` returns 404 once the first Member exists.
- **Invites:** a Full Member creates a single-use QR or link that expires in 24 hours, and chooses the role.
- **Guardians and Private:**
  - Each Dependent has at least one Guardian. A Limited Member may have Guardians too, and is told who they are.
  - Guardians are Full Members. They see everything their Dependent or Limited Member owns, Private records included.
  - Guardianship ends when the person becomes a Full Member.
  - Only an Owner, or their Guardians, can mark a record Private. Almirah-owned records can't be Private.
- **When a Member leaves:** their login is deactivated and their Person stays. Their Private records are exported to them, then deleted.
- **Enforcement:**
  - Every read goes through one data-access layer that requires a Viewer and applies the shared visibility filter.
  - Routes and AI tools never receive the raw database handle.
  - Background jobs run as the System and never serve data to a screen.
    (Added 2026-12-11, #57, after review: a job about public data, such as the daily market prices, has no Viewer and no `Scoped`. When it is registered it names its tables (the market job: Instruments, prices, rates, feeds' days and their state), and it is given a handle that reads and writes those tables only, by id, with no link following: any other table, in a join, a subquery or raw SQL, is refused at run time (`visibility.limitedTo`, tested in `core/core.test.ts`). What a Member is shown from such data is worked out through that Member's own `scoped(viewer)`. A job that stores data derived from family records, such as each Account's daily value, runs as each Member and writes only what that Member sees; what it stores inherits from the record it is derived from.)
  - A privacy test suite asserts that no endpoint or AI tool returns another Member's Private record.
- **Web:** the same Hono process serves `/api`, the server-rendered `/setup` page, and the Expo web build at `/`. The web app has full parity with the iOS app.

## Consequences

- **Private is app-level, not cryptographic.** Whoever can open the database file, in practice whoever runs the server, can read everything. The app says so plainly.
- **HTTPS is required** for iOS and for passkeys:
  - With Tailscale, use `*.ts.net` certificates.
  - With Headscale, use your own domain and a DNS-challenge certificate (Caddy or Traefik).
  - Moving domains means Members register their passkeys again.
- **Native passkeys in the iOS app don't work against a `*.ts.net` host that only the tailnet can reach.** Apple fetches the associated-domains file through its CDN. Passkeys in the web app and the password fallback still work. A public domain makes native passkeys possible.
- **A public App Store app** (deferred) would need in-app account deletion (App Review 5.1.1(v)) and a demo login for App Review.

## Considered Options

- **Magic links:** rejected for v1. They need outgoing mail.
- **OIDC (Authelia, Pocket ID):** after v1.
- **All Members equal:** the first decision, replaced. Anyone given a login, such as a teenager, would have seen the family's whole net worth and could have changed backups and Sources. Marking Accounts Private would have hidden them from a spouse too.
- **An admin above the other adults:** rejected. Full Members are equal, so neither spouse outranks the other.
- **Sharing chosen Accounts with a Limited Member:** after v1.
- **A "looks local" check** (the first version, removed 2026-12-09): the QR code and token were shown with no code to any request that came directly from a loopback, private or tailnet address with no proxy headers. A reverse proxy on the same private network that sends no such header makes every outsider look local, so an outsider could claim a fresh server. Where a request appears to come from now decides nothing.
- **Setup code in the logs only:** rejected. Scanning a QR code is easier, so the logs code is kept only as the fallback.
- **Encrypting Private records with each Owner's key:** after v1. Search, totals and the AI would all need the key.
