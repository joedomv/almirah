---
status: accepted
---

# Secrets under a master key on the host; the disk handles encryption at rest

The server holds tokens to every Member's mailbox, PDF passwords and provider keys. It also runs on a home box that loses power often and must restart unattended.

- **In scope:** a stolen or discarded disk; a leaked backup; an accidentally leaked database file; secrets in logs or API responses.
- **Out of scope:** the person running the server (ADR 0004), and an attacker running code inside the container.

## Decision

- **Secrets:** Gmail refresh tokens, the INDmoney token, PDF passwords and hints, AI and Tiingo keys, the backup password, Web Push private keys, passkey and TOTP secrets.
  - Encrypted with AES-256-GCM under one master key.
  - Write-only in the UI and never returned by the API.
  - Never logged, never sent to the AI.
  - Access tokens are kept in memory only.
- **The master key:**
  - A 32-byte file at `keys/master.key` on the host, generated on first run, mode `0400`.
  - Mounted read-only, separately from the `data/` volume, so a leaked data folder or database file never carries the key.
  - Never in an environment variable or inside the data volume.
- **Backups:** the master key goes inside the encrypted backups, so a restore needs only the backup password, which the owner keeps in a password manager. Losing the key only means re-entering secrets, never losing data. (Amended 2026-12-12: not so. With a database already there and no key, the server refuses to start and never makes a new key (OPS-13), so nothing can be re-entered through the app. A lost key is recovered only from a copy of it, or by restoring a Snapshot, which holds the key, with `almirah restore` and the backup password. Keep a copy of `keys/master.key` offline, and the backup password safe.)
- **At rest:** the database and documents are not encrypted by the app in v1. The setup docs strongly recommend host disk encryption (LUKS with TPM or passphrase unlock). Hosts with a TPM can optionally seal the key with `systemd-creds`.
- **On the devices (amended 2026-12-10, #63, after review):** the apps keep an Offline copy (APP-19 to APP-22): the last answer to each kept read, and the pinned and recently opened Documents (200 MB in all). It belongs to one server and one signed-in Member on one device: both are stored with it and checked on every read, and a mismatch erases it. It is erased whenever a session ends on the device (a 401, leaving, signing out, another tab's session change) and when the app is pointed at another server; work started before is dropped, and every write to the device goes through one queue with the erase. A kept Document is opened only while its SHA-256 matches the Document's. The app does not encrypt the copy itself; what protects it is:
  - **iOS:** files in the app's own Caches folder (`expo-file-system`, `Paths.cache`), written whole (a new file moved over the old). iOS leaves Caches out of iCloud and computer backups, which is wanted, and may empty it when storage runs low, so a Document shows as kept only while its file is there and matches. The files have iOS Data Protection's default class, Complete Until First User Authentication: encrypted under a key tied to the passcode, unreadable until the phone is first unlocked after a restart, readable while it runs after that. A phone with no passcode has no such protection. The session stays in the Keychain, and the Member it belongs to is remembered there beside it.
  - **The web:** in the page's memory only, gone when the tab closes or reloads. Never in `localStorage`, IndexedDB, the Cache API or a service worker: those outlive the tab on a shared computer, any script on the origin can read them, and they buy nothing, since the web app cannot open without its server. A session ending in one tab is told to the others by a `BroadcastChannel` carrying only the word "changed", and each erases its own copy.

## Considered Options

- **A passphrase at every restart ("locked" mode):** after v1, as an option. Frequent power cuts would leave the server idle until someone unlocks it.
- **SQLCipher plus per-file document encryption:** rejected for v1. With the key on the same machine it adds little against theft, and it needs a forked SQLite driver. The Health map revisits this, since lab reports raise the stakes.
- **An external key manager:** rejected. It's another network dependency at boot.
- **`almirah rotate-key`:** after v1.
