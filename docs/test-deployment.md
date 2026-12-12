# The test deployment

Two Almirahs on the home server, each built from a branch you choose and reached only over your tailnet, with HTTPS:

| | Demo Almirah | Real Almirah |
|---|---|---|
| Holds | the Synthetic Almirah (a made-up family); every screen says "Demo Almirah: made-up family" | nothing until you set it up at `/setup` |
| Address, on a server with Tailscale | `https://<server>.<tailnet>.ts.net:8444` | `https://<server>.<tailnet>.ts.net:8443` |
| Address, with a sidecar | `https://almirah-demo.<tailnet>.ts.net` | `https://almirah.<tailnet>.ts.net` |
| Folder | `~/almirah-test/demo/` | `~/almirah-test/real/` |
| Compose project | `almirah-demo` | `almirah-real` |
| Branches | any | `integration/v1` or `main` only: a branch's migrations may be renumbered before it merges, and real data cannot go back |

`scripts/deploy-test.sh` does it all. It clones the branch into `~/almirah-test/src/`, builds the image (`almirah-test:demo` or `almirah-test:real`), copies that branch's `compose.yml` and `compose.tailscale.yml` into the Almirah's folder, and starts it. Each folder is then an ordinary install as the README describes it, so every `docker compose` command below runs from inside it.

How the tailnet reaches an Almirah depends on the server:

- **The server is on the tailnet itself** (it has the `tailscale` command): the Almirah is published on the server alone (`127.0.0.1`), and the server's own Tailscale serves it over HTTPS at the server's name, on a port of the Almirah's own (`tailscale serve --bg --https=<port>`). No auth key, no new device, nothing to approve. `ALMIRAH_HTTPS_PORT` picks another port on a first deploy.
- **The server has no Tailscale**, or you ask with `ALMIRAH_TAILSCALE=sidecar` on a first deploy: the Almirah starts with the Tailscale sidecar (OPS-2), publishes no port, and is a device of its own on the tailnet. This needs an auth key once.

An Almirah keeps the way it was first deployed, because its address is part of its sign-in.

It runs on the server's own Docker, started by you over SSH, and not in an agent's Docker daemon: agents can read everything in theirs, and the real Almirah will hold the family's data. `ALMIRAH_TEST_DIR` moves `~/almirah-test`.

## Once

1. On the server, as your own user (`docker ps` must work without `sudo`; if it does not, `sudo usermod -aG docker $USER`, then log in again), with Docker Compose 2.24 or later and git:

   ```sh
   git clone --branch integration/v1 https://github.com/joedomv/almirah ~/almirah
   ```

   This copy is only where the script runs from; `git -C ~/almirah pull` updates the script. Until v1 is merged, the script is on `integration/v1` only, not on `main`; after the merge a plain clone works.
2. In the Tailscale admin console, check that DNS → MagicDNS and DNS → HTTPS Certificates are on. The certificate is Tailscale's, valid in any browser.
3. On a server with Tailscale: serving needs root or an operator, so either let the script use `sudo` when it asks, or run `sudo tailscale set --operator=$USER` once. Nothing else: skip step 4.
4. With a sidecar only: for each Almirah, generate an auth key: Settings → Keys → Generate auth key, not reusable and not ephemeral. Leave it on screen and run the script; it asks for the key, without echoing it, on the first run.

## Deploy

```sh
~/almirah/scripts/deploy-test.sh demo                 # or: demo <branch>
~/almirah/scripts/deploy-test.sh real
```

On a server with Tailscale, the first run reads the server's own name, writes `https://<that name>:<port>` as `PUBLIC_URL`, and asks Tailscale to serve it. That is all.

With a sidecar, the first run of each asks for its auth key, waits for the sidecar to join the tailnet, writes the name it got as `PUBLIC_URL`, and empties the key from `.env` (it is spent, and the node's identity is now in `tailscale/`). Then, in the admin console's Machines page, open the new device's menu and choose **Disable key expiry**, or it drops off the tailnet when its node key expires (180 days by default).

If Tailscale gave the name with a suffix (`almirah-1`) because the name was taken, `PUBLIC_URL` has it too: the script reads the name, never guesses it. The address the script prints at the end is the one to open.

The demo's first run also loads the made-up family. The real one prints where its setup password is: open `<address>/setup` within 30 minutes of a start (restart it to open again: `docker compose restart almirah`).

## Update

Run the same command again, with the branch if it is not `integration/v1`. It rebuilds and recreates the Almirah; `data/`, `keys/`, `tailscale/` and `.env` are kept, and the server snapshots the database before it runs a new migration (OPS-27). The compose files in the folder are replaced by the branch's own each time, so put no change of your own in them.

## Logs and status

```sh
cd ~/almirah-test/demo        # or real
docker compose ps
docker compose logs -f almirah
docker compose logs tailscale  # the sidecar: "invalid key" means the auth key was wrong or spent
```

## Reset the demo

```sh
~/almirah/scripts/deploy-test.sh reset-demo           # or: reset-demo <branch>
```

Empties `data/` and `keys/`, loads the made-up family again with new passwords, and keeps the address. There is no reset for the real Almirah; tear it down instead.

## Tear down

```sh
cd ~/almirah-test/demo && docker compose down          # or real
sudo rm -rf ~/almirah-test/demo                        # the sidecar's tailscale/ is root's
```

On a server with Tailscale, also stop serving it: `tailscale serve --https=8444 off` (8443 for the real one), and plain `rm -rf` is enough, as there is no `tailscale/` folder. With a sidecar, remove the device from the admin console's Machines page. `docker image rm almirah-test:demo` frees the image.

## Where each secret lives

Each Almirah's folder is readable by you alone (mode 700), and nothing here is ever typed on a command line, so none of it is in shell history.

- **Tailscale auth key:** typed at the script's prompt, kept in `.env` until the first login, then emptied. The node's identity is `tailscale/`, readable by root only.
- **Setup password (real):** `SETUP_PASSWORD` in `~/almirah-test/real/.env`, made by the script. Read it with `grep SETUP_PASSWORD ~/almirah-test/real/.env`; it opens nothing once the first Member exists, and you may delete the line then.
- **Demo passwords:** `~/almirah-test/demo/demo-passwords.txt` (mode 600), written by `almirah demo`, replaced on each reset.
- **Master key:** `keys/master.key` in each folder (OPS-5).
