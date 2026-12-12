# Spec: Backups and operations

**Status:** approved by the owner on 2026-12-09. Decisions come from [ADR 0001](../adr/0001-single-container-typescript-sqlite.md), [ADR 0007](../adr/0007-secrets-and-encryption-at-rest.md), [ADR 0009](../adr/0009-areas-and-the-shared-core.md) and [ADR 0010](../adr/0010-packaging-and-remote-access.md).

## Purpose

Let someone run an Almirah on their own machine with one command, keep its data safe when a disk or the machine is lost, and know at a glance whether it is healthy.

## Scope

- **In:** installing, the container and its volumes, secrets, backups, restore, upgrades, health, background jobs, logs, the build pipeline.
- **Out:** the Tailscale network itself, the host's disk encryption (documented, not built), what each job does (see the feature specs).

## Requirements

### Installing

- **OPS-1** A self-hoster gets `compose.yml`, `.env.example` and a README. `docker compose up -d` starts the Almirah.
- **OPS-2** The compose file has two services: `almirah`; `tailscale`, optional. (A `litestream` service is not built: see OPS-20.) Beside them, `keys` runs the same image once before every start and exits (OPS-5). With the Tailscale sidecar, the Almirah shares its network and publishes no port on the host. The sidecar's auth key is needed for its first login only. The sidecar is in its own file, `compose.tailscale.yml`, turned on by naming it in `COMPOSE_FILE` in `.env`, so `docker compose up -d` stays the one command. The device must keep its name: `PUBLIC_URL` is the name it really got (Tailscale adds a suffix such as `-1` when the name is taken), and its key expiry is turned off by hand in the admin console once it has joined, or it leaves the tailnet when the key expires (#69).
- **OPS-3** The Tailscale sidecar accepts a custom login server, so it works with Headscale.
- **OPS-4** The image is built for `amd64` and `arm64` and published to GHCR on every release tag, tagged `latest`, `1.x` and `1.x.y`.
- **OPS-5** The host holds `data/` (the database and Documents) and `keys/` (the master key), mounted separately. `keys/` is mounted read-only once the key exists: the `keys` service runs `almirah key` before every start, which writes the key on the first start and otherwise only reads it, and is the only service that mounts `keys/` writable. The server mounts it read-only from its first start. A missing key is written under the data folder's lock (OPS-25), and checked for again under it; beside a database with no key, it refuses and says to put the key back, as the server does (OPS-13). The server and the operator commands run as `PUID`:`PGID` from `.env` (1000 unless set), never root: the container starts as root only to give `data/` or `keys/` to that user when root owns the folder (Docker made it, or an image that ran as root wrote it), and says so in its log; a folder owned by anyone else is left alone.
- **OPS-6** `.env` holds `PUBLIC_URL`, the address Members reach the Almirah on, such as `https://almirah.example.ts.net`; the setup QR code, invite links and reset links are built from it, and sign-in takes it as its base URL. Without it, each link is built from the address its request came in on, which behind an HTTPS proxy may be plain HTTP. With `PUBLIC_URL` set, it is the origin of every link the server builds, whatever a request's headers say; sign-in's cookies are `Secure` exactly when it is https, so a home network reached over plain HTTP keeps its session. The port is published on `127.0.0.1` unless `BIND_ADDRESS` says otherwise. `.env` also holds the timezone, the image both services run (`ALMIRAH_IMAGE`, `ghcr.io/joedomv/almirah:latest` when empty), `PUID` and `PGID` (OPS-5), switches for the optional services, and the setup password (HH-2). The setup password is its one secret, and it is good only until the first Member exists: after that it opens nothing, and the self-hoster may delete it. With the Tailscale sidecar, `.env` also holds the sidecar's auth key, used for its first login only: a one-off key is spent then, and may be deleted.
- **OPS-7** Without Tailscale, the Almirah serves HTTP on its internal port for a reverse proxy the self-hoster runs. It trusts proxy headers only when `TRUSTED_PROXY` is set, and then only from the addresses or ranges it lists (`172.20.0.1, 10.0.0.2`): it names the proxy's own address or a subnet that holds only it, never a wide range. From those, `X-Forwarded-For` gives the client's address: read from the right, the first hop that is not a trusted proxy; when every hop is trusted, or one cannot be read, the client is the connection's own address. Only when `PUBLIC_URL` is not set do `X-Forwarded-Proto` and `X-Forwarded-Host` give the address links are built from, and only when each holds one value. From anyone else those headers are removed, and the client is the connection's own address. Sign-in's rate limiting and its session records use only that address.
- **OPS-8** The documented minimum is 1 vCPU and 1 GB of memory. Measured in #64 on amd64: about 85 MB at rest, at most 220 MB during a backup or an operator command.

### Secrets

- **OPS-9** On first start, if `keys/master.key` is missing, the server writes 32 random bytes there with mode `0400`.
- **OPS-10** Secrets are encrypted with AES-256-GCM under the master key: Gmail refresh tokens, INDmoney tokens, PDF passwords, provider and Tiingo keys, the backup password, Web Push private keys, passkey and TOTP secrets.
- **OPS-11** A secret is write-only. No endpoint returns one, and the app shows only that it is set.
- **OPS-12** No log line contains a secret, a token, an account number or a message body. (One exception, by design, HH-2: with no `SETUP_PASSWORD` in `.env`, the server prints the setup password it generated in its logs, so the operator can read it. Anyone who can read the logs during first run, a log collector included, can open setup until the first Member exists. Setting `SETUP_PASSWORD` in `.env` avoids it: a set one is never logged. Final review finding 9.)
- **OPS-13** If the server starts with a database but no master key, it refuses to start and says why. It never generates a new key over existing data.

### Backups

- **OPS-14** A backup target is an rclone remote and a folder on it. A Full Member adds targets in Manage, and there can be several, by pasting one remote's lines as `rclone config` writes them (`type = drive`, `token = …`). Only these backends are accepted: drive, s3, b2, dropbox, onedrive, webdav, local; wrappers such as crypt, alias or union and every other backend are refused. No option that rclone would run as a command or read as a local file is accepted (`*_command`, `*_file`, `ssh`, `env_auth` and the like): credentials are pasted inline. One section only, no control characters. A local target's folder is a full path apart from `data/` and `keys/`, links resolved. A target is checked when added and again before each use. Its configuration is a secret: kept encrypted, never shown again, and passed to rclone only in its environment, never on its command line.
- **OPS-15** Everything sent to a target is encrypted with rclone crypt under the backup password.
- **OPS-16** The backup password is set once, in Manage, before any target is added. The Member types it and sees it as they type; the app asks them to confirm they saved it, and never shows it again. It cannot be changed: of two sent at once, the second is refused. Before the Member confirms, the app says that a Snapshot holds every Member's records, Private ones included, and the master key, so anyone with the backup password and access to a target can restore the whole Almirah; the restore instructions say it again.
- **OPS-17** Each new Document is copied to every target by a job, within minutes of arriving.
- **OPS-18** Every 24 hours the server takes a consistent snapshot of the database with `VACUUM INTO` and sends it to every target, with the master key inside the encrypted snapshot. Each Snapshot has its own folder, named by when it was taken in the Almirah's time zone and made unique (`snapshots/2026-12-06T213045-1a2b3c4d/`), and a completion marker written last; only a Snapshot with its marker is restored from or kept. It counts as the target's last Snapshot as soon as its marker is written, whatever removing old ones does after. Documents it sends count as the target's last Document copy. It is sent only once the target holds every Document its own database copy names; if any is neither whole on disk nor on the target, the Snapshot is not sent. "Nightly" is every 24 hours from the server's first start, not a fixed hour. (Final review: every 24 hours from when the server started, the first at its first tick, not at a set hour of the night; "Back up now" adds one.)
- **OPS-19** Snapshots are kept for 7 days, 4 weeks and 12 months. Older ones, and unfinished ones, are removed from each target.
- **OPS-20** Not built yet. Continuous streaming (Litestream) is not built yet: backups are always encrypted before they leave the server, and a Litestream replica is not, unless it is given client-side encryption with a key of its own, which then needs a way to recover that key. Until both exist, the database leaves the server only in the nightly Snapshots.
- **OPS-21** A Document missing from disk, or whose hash is wrong, is fetched from a target, verified and restored when it is next read.
- **OPS-22** Once a week a job checks every Document's hash on disk and its presence on one target, and reports what is missing in Status and to all Full Members. It repairs at most 20 damaged files from each target a week, in that target's own queue; a listing that fails is a failure.
- **OPS-23** A backup that has failed for 24 hours raises an item for all Full Members: Home and Notifications say so to every Full Member until it works again, from the target's own state rather than a stored Review item. Failures are kept per kind of work (Document copy, Snapshot, removing old Snapshots, check), and cleared only when that work next reaches the target. Each rclone run is stopped after a time limit, and once it prints more than the Document size limit, and each target's work runs apart from the job runner and from other targets, so a target that hangs delays nothing else.

### Restore

- **OPS-24** `almirah restore --from <remote:folder> [--config <rclone.conf>] [--date <day>]` rebuilds `data/` and `keys/` on a fresh host from a target, asking for the backup password on its input, never as an argument. The target is a remote in the operator's rclone config: the file `--config` names, else rclone's usual one. Without `--date` it uses the newest snapshot; with it, that day's newest. It runs with the server stopped, in the `keys` service: `docker compose run --rm keys almirah restore …`.
- **OPS-25** Restore refuses to run over an existing database or key unless `--force` is given. It and the server hold one lock, `data/almirah.lock`, so neither works on the folder while the other runs. Everything is downloaded and checked beside the data first: the database, that the key opens its secrets, and every Document file the database names (a failed download is a failure). Just before anything moves it checks again that no database or key has appeared. With `--force`, what `data/` held is moved into `data/.before-restore-<id>/` and the old key to `keys/master.key.before-restore-<id>`, not deleted. If a move fails, those before it are undone; if undoing fails too, restore says where each file was left.
- **OPS-26** After a restore, Members sign in with their existing passwords, and Gmail and INDmoney stay connected.

### Upgrades

- **OPS-27** An upgrade is `docker compose pull && docker compose up -d`. On a stop (`docker stop`, SIGTERM or SIGINT), the server takes no new request and claims no new job, finishes the requests, the job and the backups in hand for up to 25 seconds (compose waits 30), puts a job still running back with its try not counted, closes the database, and then gives up the data folder's lock.
- **OPS-28** On start, if migrations are pending, the server snapshots the database to `data/pre-upgrade/` and then runs them. If a migration fails, the server stops and names the snapshot to restore.
- **OPS-29** The server refuses to start on a database written by a newer version.
- **OPS-30** Status shows the running version and whether a newer release exists. Nothing updates by itself. The check is off unless `RELEASE_CHECK=on` is set in `.env`; while off the server never contacts GitHub, and Status says the check is off, how to turn it on, and what that sends. When on, opening Status asks GitHub for the repo's latest published release (`api.github.com/repos/joedomv/almirah/releases/latest`), as User-Agent `almirah-server`, with no version, install id, cookie or Almirah data: GitHub sees the server's address and the time. The attempt is reserved in the database before the request, so it happens at most once a day for the database, whatever the outcome (an answer, nothing published, or a failure, each kept for the day), across restarts and Status opened twice at once. The answer is read to at most 256 KB.

### Jobs

- **OPS-31** Background jobs run inside the server process, stored in SQLite. There is no separate worker and no Redis.
- **OPS-32** A failed job is retried with exponential backoff (waits of 1, 2, 4 and 8 minutes), five tries in all, then marked failed and listed in Status.
- **OPS-33** Scheduled jobs are stored in the database. A run missed while the server was down happens once when it comes back.

### Health

- **OPS-34** `GET /healthz` returns 200 when the database opens and the job runner is alive. It needs no sign-in and reveals nothing else.
- **OPS-35** Manage → Status shows: free disk space (of the disk `DATA_DIR` is on); the last snapshot and the last Document copy for each target, and what its weekly check found missing (OPS-22); each Gmail and INDmoney connection; failed jobs; the date of the latest prices of what the Member sees held (#57: a Private Holding gives nobody else a date) ("No prices yet." until there are any); the version; and, when the job runner has stopped making progress (OPS-34), a warning in words. Every time is shown in the Almirah's time zone, named. It is a Full Member's (APP-15) and changes nothing. A connection shows the Member's name, the address and its state, as Manage → Sources does. "Recent failed jobs" are the 20 newest, each shown by what the job does and a reason in the server's own words, never its stored error, which can name a sender, a subject or a file. A failure of the Almirah's own work (backups, the scheduled runs) is shown to every Full Member; a failure of one Member's work (their Gmail fetch) only to that Member and their Guardians, as their Private records are; a job not classified for Status is never shown. A failure is gone once the same job (for the same Member) next succeeds.
  (Built, #59: of INDmoney, only the Viewer's own connection, and a failure of their daily INDmoney check only to them, not their Guardians: INDmoney's records are held for the Member alone, so nobody learns whether another Member connected it.)

### Google setup

- **OPS-36** Each self-hoster uses their own Google Cloud OAuth client. A guide inside Manage walks through creating it, step by step, then takes the client id and secret, which are stored as secrets.
- **OPS-37** The guide tells the self-hoster to publish the consent screen as "In production", and checks for the sign of a testing-mode client: a refresh token that stops working after seven days.

### Building

- **OPS-38** The repo is a pnpm workspace with `apps/server` and `apps/client`.
- **OPS-39** CI runs on every pull request: type checks; tests, including every parser fixture and the privacy suite; the import rule (the core imports no Area, and no Area imports another); a scan that fails on anything resembling a real account number, PAN or token in the repo.
- **OPS-40** The repo carries the AGPL-3.0 licence.

## Data

| Table | Holds |
|---|---|
| `secret` | name, owner (the Almirah or a Member), encrypted value |
| `backup_target` | name, folder, last snapshot, last Document copy, since when each kind of work (copy, Snapshot, removing old Snapshots, check) has failed, last check and how many Documents it lacked. Its rclone config is the secret `backup-target:<id>` |
| `job` | the queue: name, JSON payload, when due, tries so far, status (pending, running, failed), the claim's expiry, the last error (its kind only, unless the message is safe to show; never shown in Status). A finished job is deleted, with the failures of the same job before it; a failed one stays for Status until then |
| `job_schedule` | one row per recurring job, named by it: its interval and its next run. A run missed while the server was down is one job at the next start (OPS-33) |
| `document_copy` | a Document's file by its hash, target, copied at. Files are kept once per hash, so one copy serves every Document of that file |

## API

| Endpoint | Does |
|---|---|
| `GET /healthz` | Health for Docker |
| `GET /api/status` | Everything in OPS-30 and OPS-35. Full Members only |
| `GET /api/backups/targets`, `POST`, `DELETE /:id` | Backup targets, and where backups stand (`ready`, `later`, `none`) |
| `POST /api/backups/password` | Set the backup password, once |
| `POST /api/backups/later` | "Later" (APP-26): Sources may be connected, and Home warns |
| `POST /api/backups/run` | Take a snapshot now |
| `GET /api/secrets` | The names of the secrets that are set, never a value |
| `PUT /api/secrets/:name` | Set a secret; nothing reads one back |

Commands: `almirah restore`, `almirah reset-password`, `almirah deactivate-member`, and `almirah demo` (#61: loads the Synthetic Almirah into a fresh server, marked as a demo for good; see *Ask*, ASK-26).

## Screens

- **Manage → Backups:** targets and their state, the backup password step, "back up now", how to restore.
- **Manage → Status:** the list in OPS-35.
- **Manage → Sources:** the Google setup guide.

## Acceptance

1. On a clean host, `docker compose up -d` leads to a working `/setup` page with no other step.
2. The image runs on `amd64` and `arm64`.
3. A leaked copy of `data/` alone cannot decrypt any secret. The test tries with the key absent.
4. No endpoint returns a secret's value. The test calls every endpoint and scans the responses.
5. No log line holds a secret, a token, an account number or a message body. (Built as focused tests, not a scan of every log of the test run: setting a secret, or failing to, logs none of it (`core/secrets/routes.test.ts`); a failed job is logged by its kind unless its message is marked safe (`core/jobs/jobs.test.ts`); a Gmail answer that is not JSON fails without its text (`core/sources/sources.test.ts`); the hourly job's log lines hold no account number, PAN or token (`core/sources/hourly.test.ts`); INDmoney's logs hold no token (`core/sources/indmoney.test.ts`); a set setup password is never logged, and a generated one is (`setup/setup.test.ts`, HH-2, the one exception).)
6. Deleting a Document's file from disk and then opening it restores it from a target.
7. A restore onto an empty host, from the latest Snapshot, yields an Almirah where a Member signs in and sees their data, with Gmail still connected.
8. A failing migration leaves the pre-upgrade snapshot in place and the server stopped.
9. A job that fails five times appears in Status as failed.
10. A scheduled run missed during downtime happens once after restart.
11. A pull request in which an Area imports another fails CI.
12. Starting with a database and no master key fails with a clear message, and writes no new key.

## Open questions

1. **rclone and Google Drive.** Drive's rate limits, and whether rclone needs its own Google client id, have not been checked.
2. **Litestream's supported targets and Backblaze's prices** are from memory and need checking, once Litestream's replica can be encrypted (OPS-20).
3. ~~**The Google OAuth client type**~~ Settled in #40: a "Web application" client whose redirect URI is `<PUBLIC_URL>/api/sources/gmail/callback`. Google takes only an https redirect, or localhost, so connecting Gmail needs `PUBLIC_URL` set to an https address (ADR 0010). Not yet checked against a real Google account: whether a private name such as a `.ts.net` address is accepted.
4. ~~**The minimum hardware**~~ Measured in #64 (OPS-8); not yet on an arm64 machine.
5. **TPM sealing of the master key** is described in the docs as an option. Its exact steps are unverified.
6. **Targets other than a local folder are untested.** Backups and restore are tested through rclone 1.76.1's local backend with crypt on top. Google Drive, B2, SFTP and the rest have never been run.
