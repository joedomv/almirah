#!/usr/bin/env bash
# A test deployment on the home server, reached only over Tailscale (#69). Run it on the server as the user who should
# own the files (Docker access needed). What it makes, and how to read logs, reset and tear down: docs/test-deployment.md.
set -euo pipefail

USAGE='Usage: deploy-test.sh demo|real|reset-demo [branch]
  demo        the made-up family
  real        empty, for a first run at /setup
  reset-demo  the demo loaded again from nothing, at the same address
On a server that is on the tailnet itself, each is served by the server'"'"'s own Tailscale, at
https://<server>.<tailnet>.ts.net:8444 (demo) and :8443 (real): no auth key, no new device.
Without Tailscale on the server (or with ALMIRAH_TAILSCALE=sidecar) each joins the tailnet as a device of its own,
at https://almirah-demo.<tailnet>.ts.net and https://almirah.<tailnet>.ts.net, and asks for an auth key once.
branch defaults to integration/v1. Each run builds the image from it and starts or updates the instance, keeping
its data/, keys/ and, with a sidecar, its Tailscale identity (tailscale/).'

instance=${1:-}
branch=${2:-integration/v1}
reset=
case "$instance" in
  demo) host=almirah-demo https_port=8444 local_port=18081 ;;
  real) host=almirah https_port=8443 local_port=18080 ;;
  reset-demo) instance=demo host=almirah-demo https_port=8444 local_port=18081 reset=1 ;;
  *) echo "$USAGE" >&2; exit 2 ;;
esac
# A branch's migrations may be renumbered before it merges, and a database that ran them cannot go back.
if [ "$instance" = real ] && [ "$branch" != integration/v1 ] && [ "$branch" != main ]; then
  echo "The real instance runs integration/v1 or main only; try $branch on the demo." >&2
  exit 2
fi

root=${ALMIRAH_TEST_DIR:-$HOME/almirah-test}
repo=${ALMIRAH_REPO:-https://github.com/joedomv/almirah.git}
dir=$root/$instance
image=almirah-test:$instance
https_port=${ALMIRAH_HTTPS_PORT:-$https_port}
# How the tailnet reaches it: the server's own Tailscale when it has one, else a sidecar that joins as a new device.
# An Almirah keeps the way it was first deployed: its address is part of its sign-in.
mode=${ALMIRAH_TAILSCALE:-}
if [ -f "$dir/.env" ]; then
  if grep -q 'compose.tailscale.yml' "$dir/.env"; then mode=sidecar; else mode=host; fi
elif [ -z "$mode" ]; then
  if command -v tailscale > /dev/null; then mode=host; else mode=sidecar; fi
fi
if [ "$mode" != host ] && [ "$mode" != sidecar ]; then
  echo "ALMIRAH_TAILSCALE is host or sidecar, not $mode." >&2
  exit 2
fi
# .env, the demo passwords and the instance folder are for this user alone.
umask 077

# Sets NAME=value in .env. printf is a shell builtin, so a value never appears in the process list.
set_env() {
  grep -v "^$1=" .env > .env.new || true
  printf '%s=%s\n' "$1" "$2" >> .env.new
  mv .env.new .env
}

# The first name in Tailscale's status is this node's own, with a closing dot.
node_name() {
  sed -n 's/.*"DNSName": *"\([^"]*\)\.".*/\1/p' | head -n 1
}

echo "Building $image from $branch"
rm -rf "$root/src"
# Readable by all: COPY keeps each file's mode, and the image runs the server as PUID, not as the files' owner.
(umask 022 && git clone --quiet --depth 1 --branch "$branch" "$repo" "$root/src")
commit=$(git -C "$root/src" rev-parse --short HEAD)
docker build --quiet --tag "$image" --label "org.opencontainers.image.revision=$commit" "$root/src" > /dev/null
mkdir -p "$dir"
# The compose files come from the same branch as the image, so the two always agree.
cp "$root/src/compose.yml" "$root/src/compose.tailscale.yml" "$dir/"
cd "$dir"

if [ ! -f .env ]; then
  setup_password=
  # The real instance's setup password; the demo sets itself up.
  [ "$instance" = real ] && setup_password=$(head -c 18 /dev/urandom | base64)
  cat > .env <<ENV
COMPOSE_PROJECT_NAME=almirah-$instance
ALMIRAH_IMAGE=$image
PUBLIC_URL=
SETUP_PASSWORD=$setup_password
PUID=$(id -u)
PGID=$(id -g)
ENV
  if [ "$mode" = sidecar ]; then
    cat >> .env <<ENV
COMPOSE_FILE=compose.yml:compose.tailscale.yml
TS_HOSTNAME=$host
TS_AUTHKEY=
ENV
  else
    # Published on this machine only; the server's Tailscale is the one way in from anywhere else.
    cat >> .env <<ENV
COMPOSE_FILE=compose.yml
BIND_ADDRESS=127.0.0.1
HOST_PORT=$local_port
ENV
  fi
fi

if [ -n "$reset" ]; then
  docker compose down
  # As root in the container: the folders' owner may differ from this user's, and the folders themselves stay.
  docker compose run --rm -T --no-deps --entrypoint find keys /data /keys -mindepth 1 -delete
  rm -f demo-passwords.txt
fi

# With the server's own Tailscale, the address is the server's name and a port of this Almirah's own.
if [ "$mode" = host ] && ! grep -q '^PUBLIC_URL=https://' .env; then
  name=$(tailscale status --json --peers=false | node_name) || true
  if [ -z "$name" ]; then
    echo "This server's Tailscale gave no name: is it logged in (tailscale status), with MagicDNS on?" >&2
    exit 1
  fi
  set_env PUBLIC_URL "https://$name:$https_port"
fi

# A sidecar's first start joins the tailnet. The node's name is the https address, so PUBLIC_URL waits for it.
if [ "$mode" = sidecar ] && ! grep -q '^PUBLIC_URL=https://' .env; then
  if ! grep -q '^TS_AUTHKEY=.' .env; then
    read -rsp "Tailscale auth key for $host (not shown): " key
    echo
    set_env TS_AUTHKEY "$key"
  fi
  docker compose up -d tailscale
  name=
  for _ in $(seq 60); do
    name=$(docker compose exec -T tailscale tailscale status --json --peers=false 2>/dev/null | node_name) || true
    [ -n "$name" ] && break
    sleep 2
  done
  if [ -z "$name" ]; then
    # A refused key restarts the sidecar forever; the next run asks for a key again.
    docker compose stop tailscale
    set_env TS_AUTHKEY ''
    echo "The Tailscale sidecar did not join the tailnet; \"invalid key\" in its log means the key was wrong or spent." >&2
    echo "Read: cd $dir && docker compose logs tailscale. Then run this again with a new key." >&2
    exit 1
  fi
  set_env PUBLIC_URL "https://$name"
  # Spent: the node's identity is in tailscale/ now, and TS_AUTH_ONCE never logs in with a key again.
  set_env TS_AUTHKEY ''
fi

if [ "$instance" = demo ] && [ ! -e data/almirah.db ]; then
  docker compose stop almirah 2> /dev/null || true
  docker compose run --rm -T keys
  docker compose run --rm -T keys almirah demo > demo-passwords.txt
fi

docker compose up -d --wait
url=$(sed -n 's/^PUBLIC_URL=//p' .env)
if [ "$mode" = host ]; then
  # HTTPS on the tailnet only, with Tailscale's certificate, sent on to the port published on this machine alone.
  # Tailscale keeps it across restarts. Serving needs root, or this user as operator: tailscale set --operator=$USER
  target=http://127.0.0.1:$(sed -n 's/^HOST_PORT=//p' .env)
  port=${url##*:}
  tailscale serve --bg --https="$port" "$target" > /dev/null 2>&1 ||
    sudo tailscale serve --bg --https="$port" "$target" > /dev/null
fi
echo "Almirah $instance: $url ($branch at $commit)"
if [ "$instance" = demo ]; then
  echo "Each demo Member's password is in $dir/demo-passwords.txt"
elif [ -n "$(sed -n 's/^SETUP_PASSWORD=//p' .env)" ]; then
  echo "Set it up at $url/setup within 30 minutes of a start; the setup password is SETUP_PASSWORD in $dir/.env"
fi
