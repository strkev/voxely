#!/usr/bin/env bash
# Voxely – install a new binary with health check and automatic rollback.
#
#   sudo ./deploy/update.sh --binary ./voxely-linux-amd64
#
# Run from an unpacked release, it then also brings LiveKit to the version
# pinned in deploy/versions.env (checksum verified, rollback if it does not
# start). That restarts LiveKit and ends running calls.
#
# Database migrations run automatically on start. They are additive; if a
# release ever needs a destructive migration, its release notes will say so.
set -euo pipefail

BINARY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --binary) BINARY="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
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

# LiveKit: install the version this release pins. The pins come from
# deploy/versions.env next to the binary (an unpacked release) or next to this
# script; without them (only a binary was uploaded) LiveKit stays as it is.
# Never downgrades. Returns non-zero if LiveKit should have been updated but
# was not; the old version keeps running then.
LK_BIN=/usr/local/bin/livekit-server
LK_TMP=""
trap '[ -z "$LK_TMP" ] || rm -rf "$LK_TMP"' EXIT

livekit_version() { "$LK_BIN" --version 2>/dev/null | sed -n 's/.*version \([0-9][0-9.]*\).*/\1/p' | head -n1; }

livekit_healthy() {
  local port
  port=$(sed -n 's/^port:[ \t]*\([0-9][0-9]*\).*/\1/p' "$LK_CONF" | head -n1)
  for _ in $(seq 1 30); do
    if systemctl is-active --quiet livekit \
      && curl -fsS --max-time 2 -o /dev/null "http://127.0.0.1:${port:-7880}/" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}

update_livekit() {
  local pins="" f arch want sha have
  for f in "$(dirname "$BINARY")/deploy/versions.env" "$(dirname "$0")/versions.env"; do
    if [ -f "$f" ]; then pins="$f"; break; fi
  done
  if [ -z "$pins" ] || [ ! -x "$LK_BIN" ] || [ ! -f "$LK_CONF" ]; then return 0; fi
  case "$(uname -m)" in
    x86_64|amd64) arch=amd64; sha=$(sed -n 's/^LIVEKIT_SHA256_AMD64=//p' "$pins") ;;
    aarch64|arm64) arch=arm64; sha=$(sed -n 's/^LIVEKIT_SHA256_ARM64=//p' "$pins") ;;
    *) return 0 ;;
  esac
  want=$(sed -n 's/^LIVEKIT_VERSION=//p' "$pins")
  have=$(livekit_version)
  if [ -z "$want" ] || [ -z "$sha" ]; then echo "LiveKit: no pinned version in $pins" >&2; return 1; fi
  if [ "$(printf '%s\n%s\n' "$have" "$want" | sort -V | tail -n1)" = "$have" ]; then
    echo "LiveKit $have is up to date."
    return 0
  fi

  echo "updating LiveKit: ${have:-unknown} -> $want"
  LK_TMP=$(mktemp -d) || return 1
  curl -fsSL --proto '=https' --tlsv1.2 --max-time 300 -o "$LK_TMP/lk.tgz" \
    "https://github.com/livekit/livekit/releases/download/v${want}/livekit_${want}_linux_${arch}.tar.gz" || return 1
  echo "$sha  $LK_TMP/lk.tgz" | sha256sum -c --quiet - || { echo "LiveKit: checksum mismatch" >&2; return 1; }
  tar -xzf "$LK_TMP/lk.tgz" -C "$LK_TMP" livekit-server || return 1
  cp -p "$LK_BIN" "$LK_BIN.prev" || return 1
  install -m 0755 -o root -g root "$LK_TMP/livekit-server" "$LK_BIN.new" || return 1
  mv -f "$LK_BIN.new" "$LK_BIN" || return 1
  if systemctl restart livekit && livekit_healthy; then
    echo "LiveKit $want is healthy."
    return 0
  fi
  echo "LiveKit $want is unhealthy – rolling back to $have" >&2
  journalctl -u livekit -n 40 --no-pager >&2 || true
  mv -f "$LK_BIN.prev" "$LK_BIN"
  systemctl restart livekit || true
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
  # Voxely itself is updated, so a LiveKit problem is no failed update.
  update_livekit || echo "WARNING: LiveKit was not updated (still $(livekit_version)); run this again to retry" >&2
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
