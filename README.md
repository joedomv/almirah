# Almirah

A private, self-hosted app where a family keeps the important parts of its life in one place, and can ask questions about them.

It is built one Area at a time. **Money** is first: spending, bills, and what the family owns and owes, filled in from the emails banks already send. **Health** is next: reports, medical history, medicines and trends. A **Home** Area may follow.

Finance v1 is implemented and in final review.

- **New here?** Read [Almirah in plain words](docs/OVERVIEW.md).
- **What it does, in detail:** the [specs](docs/spec/README.md).
- **How it fits together:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
- **Why each choice was made:** the decision records in [`docs/adr/`](docs/adr/).
- **Waiting on the owner:** what the build decided and the owner has not confirmed, and what was never tried on the real thing, in [`docs/OWNER-DECISIONS.md`](docs/OWNER-DECISIONS.md).
- **The words it uses:** [`GLOSSARY.md`](GLOSSARY.md).

## Run it at home

### What you need

- A Linux machine (or a Mac or Windows PC with Docker Desktop) with Docker and Docker Compose 2.24 or later (tested with 5.8), on `amd64` or `arm64` (a Raspberry Pi 4 or 5 works).
- **1 CPU and 1 GB of memory at least** (OPS-8). Measured: the container uses about 85 MB at rest, and at most 220 MB while backing up or running an operator command. 2 GB leaves room for everything else.
- Disk for the database and every Document the family keeps, and somewhere else to keep backups (another disk, or a cloud drive).

### Install

```sh
mkdir -p /srv/almirah && cd /srv/almirah
curl -fsSLO https://raw.githubusercontent.com/joedomv/almirah/main/compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/joedomv/almirah/main/.env.example
# Edit .env: set SETUP_PASSWORD to at least 12 characters of your own, and PUID and PGID to the numbers `id -u` and
# `id -g` print for the user who should own the Almirah's files. Read the rest; each line says what it does.
docker compose up -d
```

Open `http://localhost:8080/setup` on this machine (to open it from another one, see [Reach it](#reach-it)), enter the setup password, and create the Almirah and its first Member. Setup is open for 30 minutes after the container starts; restart it to open it again. On an iPhone with the app, scan the QR code the page shows instead. Once the first Member exists the setup password opens nothing; you may delete it from `.env`.

**If you leave `SETUP_PASSWORD` empty,** the server makes one up and prints it in its logs (`docker compose logs almirah`), by design: that is how you read it. Anyone who can read those logs until the first Member exists, a log collector you forward them to included, can open setup. Setting `SETUP_PASSWORD` in `.env` avoids this; a password you set is never logged.

What it made beside `compose.yml`:

- `data/`: the database and the Documents.
- `keys/master.key`: the key every secret is encrypted with, kept apart from the data. **Keep a copy somewhere safe and offline**; the backups hold one too, under the backup password.

The `keys` service in `compose.yml` runs before every start and exits: it writes the key on the first start, and is the only thing that may write `keys/`. The server mounts `keys/` read-only.

**The server runs as `PUID`:`PGID` from `.env` (1000 unless you set them), never as root.** On the first start Docker makes `data/` and `keys/` owned by root, and the container gives them to that user and group, saying so in its log; a folder owned by anyone else it leaves alone. Whoever has that uid on this machine can read the database and the master key, so choose your own. A backup target that is a folder on this machine must be writable by that user too: `sudo chown -R "$(id -u):$(id -g)" /mnt/usb-disk/almirah`.

### Backups

In the app: **Manage → Backups**. Set the backup password first (write it down: without it no backup can be restored, and it cannot be changed), then add a target by pasting what `rclone config` wrote for it: Google Drive, Dropbox, OneDrive, S3, B2, WebDAV, or a local folder. Everything sent is encrypted with the backup password. Documents are copied within minutes; the database is sent every 24 hours, with the master key, as a Snapshot.

A local folder (a USB disk) must be mounted into the container. In `compose.yml`, add this line to the end of the `volumes:` list of both `keys` and `almirah`, at the same indent as the lines already there:

```yaml
      - /mnt/usb-disk/almirah:/backup
```

and add it in Manage as `[usb]` / `type = local`, folder `/backup`.

### Restore

A Snapshot holds every Member's records, Private ones included, and the master key: anyone with the backup password and the target can restore the whole Almirah, and see all of it. Keep both apart.

On a new machine, or after losing `data/` or `keys/`:

1. On a new machine, install as above and `mkdir data`, but do not start it. On this one, stop the server first: `docker compose stop almirah`.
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

**Upgrading an install from before the server stopped running as root:** first set `PUID` and `PGID` in `.env` to your own `id -u` and `id -g`. Those older images wrote `data/` and `keys/` as root; on the first start of a newer one the container gives both folders, with the database and the master key, to `PUID`:`PGID`, and without them that is uid 1000, which on a shared machine may be someone else. A local backup folder the old image wrote is root's too: give it to the same user (`sudo chown -R "$(id -u):$(id -g)" /mnt/usb-disk/almirah`), or its backups fail.

### Reach it

Choose one. Each says what to set in `.env`; `docker compose up -d` applies it.

- **This machine only** (the default). Nothing to set: the Almirah is published on `127.0.0.1:8080`, and nothing else on the network can reach it. `HOST_PORT` changes the port.
- **The home network, over plain HTTP.** For a browser on the same network; the iPhone app needs HTTPS, so use one of the next two for it.

  ```sh
  BIND_ADDRESS=0.0.0.0                       # or this machine's own address on the home network
  PUBLIC_URL=http://192.168.1.20:8080        # this machine's address, as the other devices type it
  ```

  Passwords cross the home network unencrypted this way, so do not publish this port beyond it.
- **Behind your own reverse proxy** (Caddy, Traefik, nginx) on this machine, with a real certificate. Point it at `127.0.0.1:8080`, and:

  ```sh
  PUBLIC_URL=https://almirah.example.org
  TRUSTED_PROXY=172.20.0.1                   # see below
  ```

  The proxy reaches the server through Docker, so the server sees it at the Almirah network's gateway address: `docker network inspect almirah_default --format '{{(index .IPAM.Config 0).Gateway}}'` prints it (the network is named after the folder holding `compose.yml`). Name that one address, or a subnet that holds only your proxy; never a wide range such as `172.16.0.0/12`, which would believe any container on this machine about who is connecting. Only requests from `TRUSTED_PROXY` may say, in `X-Forwarded-For`, who the client is, and, while `PUBLIC_URL` is empty, which address they used (`X-Forwarded-Proto`, `X-Forwarded-Host`, one value each); the proxy must set these headers itself, replacing any a client sent. Without `TRUSTED_PROXY` they are ignored.
- **Tailscale.** Download `compose.tailscale.yml` beside `compose.yml`, and set:

  ```sh
  COMPOSE_FILE=compose.yml:compose.tailscale.yml   # on Windows, separate them with ; instead
  TS_AUTHKEY=tskey-auth-...        # from Tailscale's admin console → Settings → Keys; a secret
  PUBLIC_URL=https://almirah.<your tailnet>.ts.net
  ```

  `docker compose up -d` then starts a Tailscale sidecar; the Almirah shares its network, publishes no port on this machine, and is at `https://almirah.<your tailnet>.ts.net` for every device on your tailnet. Turn on MagicDNS and HTTPS certificates for the tailnet in Tailscale's admin console (DNS → MagicDNS, DNS → HTTPS Certificates). The auth key is used for the first login only: the node's identity is then kept in `tailscale/`, and a one-off key may be removed from `.env`. A wrong or spent key makes the sidecar restart again and again, saying `invalid key` in `docker compose logs tailscale`. Once it has joined, choose **Disable key expiry** for the device in the admin console's Machines page, or it leaves the tailnet when its key expires (180 days by default).

  `TS_HOSTNAME` changes the `almirah` in the address, and `PUBLIC_URL` must match the name the device really got: if the name was taken, Tailscale adds a suffix (`almirah-1`), and sign-in fails until `PUBLIC_URL` says so. `docker compose exec tailscale tailscale status --json --peers=false | grep DNSName` prints it. Instead of `COMPOSE_FILE`, you may pass both files every time: `docker compose -f compose.yml -f compose.tailscale.yml up -d`.

  **Headscale:** set `TS_LOGIN_SERVER=https://headscale.example.org`, and the sidecar registers with it. The HTTPS certificate is another matter: Tailscale issues it, and whether your Headscale can is for you to arrange and check ([Headscale's DNS and certificates](https://headscale.net/development/ref/dns/)). Until it can, the Almirah is not reachable over HTTPS that way.

### What the server asks of the internet

Nothing about the family leaves the server unless a line below says so. Each is the server's own request, and each can be turned off.

- **Market data, once a day** (HLD-11). On unless `MARKET_DATA=off` in `.env`. Whole public files are fetched every day whether or not anything is held, and filtered on the server, so these hosts learn that an Almirah fetched their file that day, and nothing about what it holds:
  - `nsearchives.nseindia.com` and `www.bseindia.com`: each exchange's closing prices, one file per trading day;
    **BSE is currently unreadable from Node:** since 2026-12-11 its replies carry a header Node's HTTP parser refuses, so every BSE request fails and Notifications shows BSE as a failing feed. NSE and AMFI cover most holdings; an Instrument only BSE lists is valued from its statement and tagged "valued from statement".
  - `portal.amfiindia.com`: mutual fund NAVs, one report per day;
  - `npstrust.org.in`: NPS NAVs, the latest file;
  - `www.rbi.org.in`, then `www.fbil.org.in` when RBI does not answer, then `www.ecb.europa.eu` (its whole-history archive): the USD/INR reference rate. FBIL allows no commercial use of its rates without its written permission; a family's own server is not commercial use.

  Past days' files are fetched over a fixed window, from 1 January of last year, whatever is held and since when; a burst of them follows when a newly held Instrument is first priced, which says that something new is held, never what.
- **`api.tiingo.com`**, only once a Full Member sets a Tiingo key in Manage → Sources: the one feed asked per Instrument, from 1 January of the year each was first held, so **Tiingo learns which US tickers the family holds, and those years**, with the key of the self-hoster's own free account. Without a key, US holdings are valued from their last statement.
- **`mcp.indmoney.com`**, only for a Member who connects their own INDmoney in Manage → Sources (HLD-23): once a day, their holdings, with read-only access. INDmoney learns that this Almirah checks that account daily; it is sent nothing about the family. The Almirah registers itself with INDmoney once. Disconnecting is the switch: no request is made for that Member after it.
- **`api.github.com`**, only with `RELEASE_CHECK=on`: once a day, whether a newer release exists (OPS-30).
- **Google**, once a Member connects Gmail: `oauth2.googleapis.com` and `gmail.googleapis.com`, every 5 minutes for each connected inbox. The consent page a Member opens to connect is `accounts.google.com`, in their own browser. Disconnecting Gmail in Manage → Sources stops that inbox's requests.
- **Cloud models**: `api.anthropic.com` and `api.openai.com`, only once that provider's key is set in Manage → AI models (what is sent is in the spec, *Ask and AI*). Removing the key, or making a job local-only there, stops them.
- **A local model**: the Ollama at `OLLAMA_URL` (default `http://localhost:11434/v1`), with no key, for any job whose model or fallback names `ollama:`. It must resolve to this machine or your private network, or it is never called; it may still be another machine on your network. Remove Ollama from every job's model and fallback in Manage → AI models to stop those requests.
- **Your backup targets**: each target's own host, as its rclone config says, encrypted. Removing the target stops its scheduled requests.

In one place, the switches: `MARKET_DATA=off` (the market hosts above, and Tiingo); removing the Tiingo key (`api.tiingo.com`); disconnecting Gmail or INDmoney (Google, `mcp.indmoney.com`); leaving `RELEASE_CHECK` off (`api.github.com`); removing a provider's key or choosing local-only (the cloud models); removing Ollama from the jobs' settings (`OLLAMA_URL`); removing a backup target (its host).

### iPhone app

The family installs it through TestFlight: see [Building the iOS app for TestFlight](docs/ios-testflight.md). Anyone else can add the web app to their Home Screen from Safari.

### Operator commands

```sh
docker compose exec almirah almirah reset-password asha@example.org   # a one-hour link, when no other Member can help
docker compose run --rm keys almirah restore ...                      # see Restore
docker compose run --rm keys almirah demo                             # a fresh server only: a made-up family to show the app; prints each Member's password once, and the Almirah stays marked as a demo
```

## Work on it

Needs Node 24 (Node 22.18 or later also works) and pnpm, which `corepack enable` provides.

```sh
pnpm install
pnpm build                # the web app, into apps/client/dist
CLIENT_DIR=apps/client/dist pnpm start
pnpm check                # what CI runs: type checks, lint, tests, the import rule, the secrets scan
pnpm eval anthropic:claude-sonnet-5-5   # Ask's eval against a real model (ANTHROPIC_API_KEY; EVAL_PRICE_IN/OUT for the cost); `pnpm eval scripted` needs no key
docker compose up -d --build   # the image, from this checkout
```

To try a branch on a phone: [the test deployment](docs/test-deployment.md), a Demo Almirah and an empty one on a home server, each at its own https address on the tailnet, built from a branch with one command.

### Settings when the server runs outside Compose

`.env` is read by Compose, which passes the server only the settings `compose.yml` names (each is explained in `.env.example`). A setting below that is not in `compose.yml`, such as `RCLONE`, does nothing in `.env`: the image keeps its own value. Run directly (`pnpm start`, `node apps/server/src/main.ts`), the server reads these from its environment, as well as every setting `compose.yml` passes:

| Setting | What it is | Default run directly | In the image |
|---|---|---|---|
| `DATA_DIR` | The database and the Documents | `data` | `/data` |
| `KEYS_DIR` | Where `master.key` is kept | `keys` | `/keys` |
| `PORT` | The port the server listens on | `8080` | `8080` |
| `CLIENT_DIR` | The web app's build to serve at `/`; unset, only the API and `/setup` are served | unset | the image's build |
| `RCLONE` | The rclone binary backups run | `rclone` on the `PATH` | the image's own |
| `STOP_WAIT_MS` | How long a stopping server finishes the work in hand before it closes the database | `25000` | `25000` |

`pnpm eval` reads `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` for the model named, `OLLAMA_URL` for a local one, and `EVAL_PRICE_IN` and `EVAL_PRICE_OUT` (dollars per million tokens) to work out the cost. The server reads `OLLAMA_URL` too, but never the two API keys or the prices: its provider keys are set in Manage → AI models.

### For maintainers: releases

A tag such as `v1.2.3` should build the image for `amd64` and `arm64` and push it to GHCR as `latest`, `1.2` and `1.2.3` (OPS-4). The workflow that does it, `.github/workflows/release.yml`, is not on `main` yet: it was written on the local branch `local/ci-workflow` (with the CI workflow, `ci.yml`), because the token that wrote it cannot push workflow files. The owner pushes that branch's two workflow files to `main`, then makes the package public in GitHub → Packages → almirah → Package settings, so `docker compose pull` needs no login.

## Licence

[AGPL-3.0](LICENSE).
