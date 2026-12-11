#!/bin/sh
# The container starts as root only to hand the mounted folders to `node`, then runs its command as `node`.
# Docker makes a missing ./data or ./keys owned by root, and images before this one ran as root and wrote files as root.
set -e
if [ "$(id -u)" = 0 ]; then
  for dir in "$DATA_DIR" "$KEYS_DIR"; do
    # Fails on a read-only mount (keys/ once the key exists), where the `keys` service has already done it.
    find "$dir" ! -user node -exec chown node:node {} + 2>/dev/null || true
  done
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
