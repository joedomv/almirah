---
status: accepted
---

# Packaging: one compose file, Tailscale for HTTPS, a relay later

A stranger should be able to self-host Almirah with one command, and the family's phones need HTTPS to reach a home server. Tailscale gives both the native app and the web app HTTPS with no code from us, so v1 uses it. An end-to-end encrypted relay (as Paseo uses) would remove the VPN from each phone, but someone must run it and it is security-critical code, so it comes after v1.

## Decision

- **What a self-hoster gets:** `compose.yml`, `.env.example` and a README. Run `docker compose up -d`, then open `/setup` and enter the setup password.
- **Containers:** `almirah` (server, web app, rclone on a schedule), plus an optional `tailscale` sidecar whose network Almirah shares. With the sidecar, Almirah is at `https://almirah.<tailnet>.ts.net` and no host port is published. The sidecar accepts a custom login server, so Headscale works. It lives in `compose.tailscale.yml`, turned on by `COMPOSE_FILE` in `.env`, so the command stays the same. (Amended in #64:) a third service, `keys`, runs the same image once before every start and exits: it writes the master key on the first start and is the only one that mounts `keys/` writable, so the server mounts it read-only (OPS-5); restore runs in it. It is not a second server: ADR 0001's one container still holds everything that runs. The server runs as `PUID`:`PGID` from `.env`, not root; the container starts as root only to give a root-owned `data/` or `keys/` to that user, and says so. The port is published on `127.0.0.1` unless `BIND_ADDRESS` says otherwise; plain HTTP on the home network is a choice the README spells out, with `PUBLIC_URL` set to that address. A stop finishes the work in hand for up to 25 s before the database closes. (Amended 2026-12-12, #69:) the test deployment (`scripts/deploy-test.sh`, [the doc](../test-deployment.md)) runs a Demo Almirah and an empty one side by side on a home server, each behind its own sidecar, its own device on the tailnet. `PUBLIC_URL` must be the name the device really got, which Tailscale suffixes when the name is taken, so the script reads it from the sidecar rather than guessing; the device's key expiry must be turned off by hand; `ALMIRAH_IMAGE` in `.env` names the image both services run.
- **Image:** multi-arch (`amd64`, `arm64`) on GHCR, built by GitHub Actions on each tag (`latest`, `1.x`, `1.x.y`).
- **Host layout:** `/srv/almirah/` with `compose.yml`, `.env`, `data/` and `keys/`. `.env` holds no lasting secret: its one secret is the setup password, which opens nothing once the first Member exists. With the sidecar, it also holds the Tailscale auth key, needed for the sidecar's first login only (`TS_AUTH_ONCE`); a one-off key is spent then and may be removed. With Headscale, registration works; the HTTPS certificate is the operator's to arrange. A `litestream` service was planned; it is not built, as ADR 0001 says: its replica would leave the server unencrypted. Every other secret is entered in the web UI and stored under the master key (ADR 0007).
- **Upgrades:** `docker compose pull && docker compose up -d`. On start, Almirah snapshots the database and then runs migrations. Manage → Status shows the version and, only when `RELEASE_CHECK=on` in `.env`, whether a newer one exists: then the server asks GitHub's API once a day, as `almirah-server` with nothing about the install, so GitHub sees the server's address and the time. Off by default, because the server otherwise contacts nothing the family did not set up. No auto-update.
- **HTTPS without Tailscale:** the self-hoster's own Caddy or Traefik with a DNS-challenge certificate. Almirah trusts proxy headers only from the addresses in `TRUSTED_PROXY`: the proxy's own address, never a wide range.
- **Google setup:** each self-hoster creates their own Google Cloud OAuth client for the Gmail API, published "In production". A setup wizard in Almirah walks through the steps. The client type is settled at build time.
- **Health:** `/healthz`, plus a Settings page showing disk space, last backup, Gmail connections, jobs and price freshness.
- **Minimum hardware:** 1 vCPU and 1 GB RAM, 2 GB recommended. Measured in #64: about 85 MB at rest, at most 220 MB while backing up.
- **iOS:** the family installs through TestFlight, built with EAS Build and uploaded with EAS Submit ([the steps](../ios-testflight.md)) (paid Apple Developer account, internal testers, a new build at least every 90 days). Other self-hosters use the Home Screen web app. Bill reminders are local notifications on iOS, with generic words only. (Amended in #52, decided in build, owner to confirm: no Web Push in v1, as v1 has no push service; the web app lists due and overdue Cycles in Notifications and on Home while it is open, and gives no reminder while it is closed.)
- **Hooks for a later relay:** the setup and invite QR codes carry the server's public key, and the client reaches the server through one transport module.

## Considered Options

- **A relay in v1:** rejected. It needs a public relay someone runs, the web app can't load through it cleanly, and native passkeys still wouldn't work.
- **Auto-update:** left to the self-hoster.
- **A public App Store app and push relay:** after v1.
