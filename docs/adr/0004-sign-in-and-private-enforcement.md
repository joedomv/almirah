---
status: accepted
---

# Sign-in, first run, and enforcing Private in one data-access layer

A family Almirah has a few Members, all equal. The risk worth designing against is one Member's Private records leaking to another, through a screen, a total or the AI. A second risk is a stranger claiming a freshly started server. Remote access stays outside the app: the household uses Tailscale, and Headscale is a drop-in later.

## Decision

- **Sign-in:**
  - A password, with an optional passkey and TOTP. The password is the fallback that always works, because passkeys are bound to the server's domain.
  - Built on better-auth, stored in SQLite via Kysely.
  - Each device gets a long-lived session in the iOS Keychain. Devices are listed in settings and revocable one by one.
- **All Members are equal.** There is no admin role in v1. Every Member can do everything except see another Member's Private records.
- **First run:**
  - While no Member exists, the server renders a `/setup` page itself (not part of the Expo app). The page shows a QR code that carries the server URL and a one-time setup token. The iOS app scans it, or setup completes in the browser.
  - Protection, in layers:
    1. **The token is the real lock:** 128-bit, printed in the logs, and required for every setup action.
    2. **"Looks local" check:** the QR is shown only to requests coming directly from a loopback, private or tailnet (100.64.0.0/10) address with no proxy headers (`X-Forwarded-For`, `Forwarded`, `CF-Connecting-IP`, Tailscale Funnel's header). Anyone else must type the code from the logs.
    3. **Short window:** setup mode closes 30 minutes after the container starts. Restarting reopens it.
    4. **Closed for good:** `/setup` returns 404 once the first Member exists.
- **Invites:** a Member creates a single-use QR or link that expires in 24 hours.
- **Guardians and Private:**
  - Each Dependent has at least one Guardian.
  - Only an Owner, or a Dependent's Guardians, can mark a record Private. Almirah-owned records can't be Private.
- **When a Member leaves:** their login is deactivated and their Person stays. Their Private records are exported to them, then deleted.
- **Enforcement:**
  - Every read goes through one data-access layer that requires a Viewer and applies the shared visibility filter.
  - Routes and AI tools never receive the raw database handle.
  - Background jobs run as the System and never serve data to a screen.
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
- **An admin role:** rejected. A family of two doesn't need one.
- **Setup code in the logs only:** rejected. Scanning a QR code is easier, so the logs code is kept only as the fallback.
- **Encrypting Private records with each Owner's key:** after v1. Search, totals and the AI would all need the key.
