#!/bin/sh
# The container starts as root only to hand root-owned folders to PUID:PGID, then runs its command as that user.
# A folder is root-owned when Docker has just made it (a first start) or an image before 0.2, which ran as root, wrote it.
# A folder owned by anyone else is left alone: the operator chose its owner.
set -e
PUID=${PUID:-1000}
PGID=${PGID:-1000}
case "$PUID" in "" | *[!0-9]*) PUID=x ;; esac
case "$PGID" in "" | *[!0-9]*) PGID=x ;; esac
if [ "$PUID" = x ] || [ "$PGID" = x ] || [ "$PUID" -eq 0 ] || [ "$PGID" -eq 0 ]; then
  echo "PUID and PGID in .env must be the numbers of the user and group that own data/ and keys/ on the host, not root's." >&2
  exit 1
fi
if [ "$(id -u)" = 0 ]; then
  for dir in "$DATA_DIR" "$KEYS_DIR"; do
    # A read-only mount (keys/ for the server) cannot change, and the `keys` service, which mounts it writable, ran first.
    if [ "$(stat -c %u "$dir")" = 0 ] && [ -w "$dir" ] && chown -R "$PUID:$PGID" "$dir" 2>/dev/null; then
      echo "Gave $dir, which root owned, to user $PUID and group $PGID (PUID and PGID in .env)."
    fi
  done
  # rclone reads nothing from HOME (its settings come in its environment); /tmp is writable by any user.
  export HOME=/tmp
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups -- "$@"
fi
exec "$@"
