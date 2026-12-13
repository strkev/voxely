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

# LiveKit webhooks (Voxely >= v2.6): installations set up before them get the
# webhook block once. Idempotent; LiveKit restarts only when it was added,
# which ends running calls this one time. If the update is rolled back, the
# old version just rejects the webhooks (harmless).
LK_CONF=/etc/livekit/livekit.yaml
if [ -f "$LK_CONF" ] && ! grep -q '^webhook:' "$LK_CONF"; then
  # The first key under "keys:" (the one Voxely uses, see setup-server.sh).
  LK_KEY=$(awk '/^keys:/ { getline; sub(/^[ \t]+/, ""); sub(/:.*/, ""); print; exit }' "$LK_CONF")
  if [ -n "$LK_KEY" ]; then
    cp -p "$LK_CONF" "$LK_CONF.bak"
    cat >> "$LK_CONF" <<EOF
# Voxely learns who is connected to the media server (and ends media
# sessions without room membership). Delivered over loopback, signed.
webhook:
  api_key: $LK_KEY
  urls:
    - http://127.0.0.1:8080/api/livekit/webhook
EOF
    echo "LiveKit: webhooks enabled, restarting LiveKit"
    if ! { systemctl restart livekit && sleep 3 && systemctl is-active --quiet livekit; }; then
      echo "LiveKit did not restart with webhooks – restoring its config" >&2
      mv -f "$LK_CONF.bak" "$LK_CONF"
      systemctl restart livekit || true
    else
      rm -f "$LK_CONF.bak"
    fi
  else
    echo "LiveKit: no API key found in $LK_CONF – webhooks not enabled" >&2
  fi
fi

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
