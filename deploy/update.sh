#!/usr/bin/env bash
# Voxely – install a new binary with health check and automatic rollback.
#
#   sudo ./deploy/update.sh --binary ./voxely-linux-amd64
#
# Database migrations run automatically on start. They are additive; if a
# release ever needs a destructive migration, its release notes will say so.
set -euo pipefail

BINARY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --binary) BINARY="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }
[ -n "$BINARY" ] && [ -f "$BINARY" ] || { echo "--binary <file> is required" >&2; exit 2; }

NEW_VERSION=$("$BINARY" version) || { echo "binary does not run on this host" >&2; exit 1; }
OLD_VERSION=$(/usr/local/bin/voxely version 2>/dev/null || echo none)
echo "updating Voxely: $OLD_VERSION -> $NEW_VERSION"

healthy() {
  for _ in $(seq 1 30); do
    /usr/local/bin/voxely healthcheck >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}

if [ -f /usr/local/bin/voxely ]; then
  cp -p /usr/local/bin/voxely /usr/local/bin/voxely.prev
fi
install -m 0755 -o root -g root "$BINARY" /usr/local/bin/voxely.new
mv -f /usr/local/bin/voxely.new /usr/local/bin/voxely
systemctl restart voxely

if healthy; then
  echo "Voxely $NEW_VERSION is healthy."
  exit 0
fi

echo "new version is unhealthy – rolling back" >&2
journalctl -u voxely -n 40 --no-pager >&2 || true
if [ -f /usr/local/bin/voxely.prev ]; then
  mv -f /usr/local/bin/voxely.prev /usr/local/bin/voxely
  systemctl restart voxely
  healthy && echo "rolled back to $OLD_VERSION" >&2
fi
exit 1
