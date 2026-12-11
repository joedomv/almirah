# Almirah

A private, self-hosted app where a family keeps the important parts of its life in one place, and can ask questions about them.

It is built one Area at a time. **Money** is first: spending, bills, and what the family owns and owes, filled in from the emails banks already send. **Health** is next: reports, medical history, medicines and trends. A **Home** Area may follow.

The first version, the money Area, is designed and being built.

- **New here?** Read [Almirah in plain words](docs/OVERVIEW.md).
- **What it does, in detail:** the [specs](docs/spec/README.md).
- **How it fits together:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
- **Why each choice was made:** the decision records in [`docs/adr/`](docs/adr/).
- **The words it uses:** [`GLOSSARY.md`](GLOSSARY.md).

## Run it at home

### What you need

- A Linux machine (or a Mac or Windows PC with Docker Desktop) with Docker and Docker Compose, on `amd64` or `arm64` (a Raspberry Pi 4 or 5 works).
- **1 CPU and 1 GB of memory at least** (OPS-8). Measured: the container uses about 85 MB at rest, and at most 220 MB while backing up or running an operator command. 2 GB leaves room for everything else.
- Disk for the database and every Document the family keeps, and somewhere else to keep backups (another disk, or a cloud drive).

### Install

```sh
mkdir -p /srv/almirah && cd /srv/almirah
curl -fsSLO https://raw.githubusercontent.com/joedomv/almirah/main/compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/joedomv/almirah/main/.env.example
# Edit .env: set SETUP_PASSWORD to at least 12 characters of your own. Read the rest; each line says what it does.
docker compose up -d
```

Open `http://<this machine>:8080/setup`, enter the setup password, and create the Almirah and its first Member. On an iPhone with the app, scan the QR code the page shows instead. Once the first Member exists the setup password opens nothing; you may delete it from `.env`.

What it made beside `compose.yml`:

- `data/`: the database and the Documents.
- `keys/master.key`: the key every secret is encrypted with, kept apart from the data. **Keep a copy somewhere safe and offline**; the backups hold one too, under the backup password.

The `keys` service in `compose.yml` runs before every start and exits: it writes the key on the first start, and is the only thing that may write `keys/`. The server mounts `keys/` read-only.

**The server runs as the user `node` (uid 1000), not root.** On each start the container gives `data/` and `keys/` to uid 1000, so on the host they belong to whoever has uid 1000. A backup target that is a folder on this machine must be writable by uid 1000 too: `sudo chown -R 1000:1000 /mnt/usb-disk/almirah`.

### Backups

In the app: **Manage → Backups**. Set the backup password first (write it down: without it no backup can be restored, and it cannot be changed), then add a target by pasting what `rclone config` wrote for it: Google Drive, Dropbox, OneDrive, S3, B2, WebDAV, or a local folder. Everything sent is encrypted with the backup password. Documents are copied within minutes; the database is sent every 24 hours, with the master key, as a Snapshot.

A local folder (a USB disk) must be mounted into the container. Add it to `compose.yml` under both `keys` and `almirah`:

```yaml
    volumes:
      - /mnt/usb-disk/almirah:/backup
```

and add it in Manage as `[usb]` / `type = local`, folder `/backup`.

### Restore

On a new machine, or after losing `data/` or `keys/`:

1. Install as above, and `mkdir data`, but do not start it.
2. Put an rclone config that reaches your target in `data/rclone.conf` (`rclone config` writes one; for a local folder it is two lines: `[usb]` and `type = local`, with the folder mounted as above).
3. Run, and type the backup password when asked:

   ```sh
   docker compose run --rm keys almirah restore --from usb:/backup --config /data/rclone.conf
   ```

   Add `--date 2026-12-01` for that day's newest Snapshot instead of the latest. It refuses to run over an existing database or key unless you add `--force`, which moves the old ones aside rather than deleting them.
4. `docker compose up -d`. Members sign in with their passwords as before.

### Upgrade

```sh
docker compose pull && docker compose up -d
```

The server copies the database to `data/pre-upgrade/` before it changes anything, then upgrades it. Nothing updates by itself. Read the release notes first: when `compose.yml` changes, download it again.

### Reach it from elsewhere

The phones need HTTPS. Two ways:

- **Tailscale (simplest).** Add to `.env`:

  ```sh
  COMPOSE_FILE=compose.yml:compose.tailscale.yml
  TS_AUTHKEY=tskey-auth-...        # from Tailscale's admin console → Settings → Keys; a secret
  PUBLIC_URL=https://almirah.<your tailnet>.ts.net
  ```

  and download `compose.tailscale.yml` beside `compose.yml`. `docker compose up -d` then starts a Tailscale sidecar; the Almirah shares its network, publishes no port on this machine, and is at `https://almirah.<your tailnet>.ts.net` for every device on your tailnet. With **Headscale**, also set `TS_LOGIN_SERVER=https://headscale.example.org`. Turn on HTTPS certificates for the tailnet in Tailscale's admin console (DNS → HTTPS Certificates).
- **Your own reverse proxy** (Caddy, Traefik, nginx) with a real certificate. Point it at port 8080, set `PUBLIC_URL` to its address, and set `TRUSTED_PROXY` to the address the proxy connects from (for a proxy in another Docker network on this host, `172.16.0.0/12`). Without `TRUSTED_PROXY`, the server ignores `X-Forwarded-*` headers.

`HOST_PORT` in `.env` changes the port published on this machine (8080).

### iPhone app

The family installs it through TestFlight: see [Building the iOS app for TestFlight](docs/ios-testflight.md). Anyone else can add the web app to their Home Screen from Safari.

### Operator commands

```sh
docker compose exec almirah almirah reset-password asha@example.org   # a one-hour link, when no other Member can help
docker compose run --rm keys almirah restore ...                      # see Restore
```

## Work on it

Needs Node 24 (Node 22.18 or later also works) and pnpm, which `corepack enable` provides.

```sh
pnpm install
pnpm build                # the web app, into apps/client/dist
CLIENT_DIR=apps/client/dist pnpm start
pnpm check                # what CI runs: type checks, lint, tests, the import rule, the secrets scan
docker compose up -d --build   # the image, from this checkout
```

### For maintainers: releases

A tag such as `v1.2.3` should build the image for `amd64` and `arm64` and push it to GHCR as `latest`, `1.2` and `1.2.3` (OPS-4). The workflow that does it, `.github/workflows/release.yml`, is not on `main` yet: it was written on the local branch `local/ci-workflow` (with the CI workflow, `ci.yml`), because the token that wrote it cannot push workflow files. The owner pushes that branch's two workflow files to `main`, then makes the package public in GitHub → Packages → almirah → Package settings, so `docker compose pull` needs no login.

## Licence

[AGPL-3.0](LICENSE).
