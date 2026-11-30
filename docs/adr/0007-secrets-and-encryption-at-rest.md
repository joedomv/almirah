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
- **Backups:** the master key goes inside the encrypted backups, so a restore needs only the backup password, which the owner keeps in a password manager. Losing the key only means re-entering secrets, never losing data.
- **At rest:** the database and documents are not encrypted by the app in v1. The setup docs strongly recommend host disk encryption (LUKS with TPM or passphrase unlock). Hosts with a TPM can optionally seal the key with `systemd-creds`.

## Considered Options

- **A passphrase at every restart ("locked" mode):** after v1, as an option. Frequent power cuts would leave the server idle until someone unlocks it.
- **SQLCipher plus per-file document encryption:** rejected for v1. With the key on the same machine it adds little against theft, and it needs a forked SQLite driver. The Health map revisits this, since lab reports raise the stakes.
- **An external key manager:** rejected. It's another network dependency at boot.
- **`almirah rotate-key`:** after v1.
