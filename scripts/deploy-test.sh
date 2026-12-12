#!/usr/bin/env bash
# A test deployment on the home server, reached only over Tailscale (#69). Run it on the server as the user who should
# own the files (Docker access needed). What it makes, and how to read logs, reset and tear down: docs/test-deployment.md.
set -euo pipefail

USAGE='Usage: deploy-test.sh demo|real|reset-demo [branch]
  demo        the made-up family, at https://almirah-demo.<tailnet>.ts.net
  real        empty, for a first run at /setup, at https://almirah.<tailnet>.ts.net
  reset-demo  the demo loaded again from nothing, at the same address
branch defaults to integration/v1. Each run builds the image from it and starts or updates the instance, keeping
its data/, keys/ and Tailscale identity (tailscale/).'

instance=${1:-}
branch=${2:-integration/v1}
reset=
case "$instance" in
  demo) host=almirah-demo ;;
  real) host=almirah ;;
  reset-demo) instance=demo host=almirah-demo reset=1 ;;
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
# .env, the demo passwords and the instance folder are for this user alone.
umask 077

# Sets NAME=value in .env. printf is a shell builtin, so a value never appears in the process list.
set_env() {
  grep -v "^$1=" .env > .env.new || true
  printf '%s=%s\n' "$1" "$2" >> .env.new
  mv .env.new .env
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
  cat > .env <<EOF
COMPOSE_PROJECT_NAME=almirah-$instance
COMPOSE_FILE=compose.yml:compose.tailscale.yml
ALMIRAH_IMAGE=$image
TS_HOSTNAME=$host
TS_AUTHKEY=
PUBLIC_URL=
SETUP_PASSWORD=$setup_password
PUID=$(id -u)
PGID=$(id -g)
EOF
fi

if [ -n "$reset" ]; then
  docker compose down
  # As root in the container: the folders' owner may differ from this user's, and the folders themselves stay.
  docker compose run --rm -T --no-deps --entrypoint find keys /data /keys -mindepth 1 -delete
  rm -f demo-passwords.txt
fi

# The first start joins the tailnet. The node's name is the https address, so PUBLIC_URL waits for it.
if ! grep -q '^PUBLIC_URL=https://' .env; then
  if ! grep -q '^TS_AUTHKEY=.' .env; then
    read -rsp "Tailscale auth key for $host (not shown): " key
    echo
    set_env TS_AUTHKEY "$key"
  fi
  docker compose up -d tailscale
  name=
  for _ in $(seq 60); do
    name=$(docker compose exec -T tailscale tailscale status --json --peers=false 2>/dev/null |
      sed -n 's/.*"DNSName": *"\([^"]*\)\.".*/\1/p' | head -n 1) || true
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
echo "Almirah $instance: $url ($branch at $commit)"
if [ "$instance" = demo ]; then
  echo "Each demo Member's password is in $dir/demo-passwords.txt"
elif [ -n "$(sed -n 's/^SETUP_PASSWORD=//p' .env)" ]; then
  echo "Set it up at $url/setup within 30 minutes of a start; the setup password is SETUP_PASSWORD in $dir/.env"
fi
