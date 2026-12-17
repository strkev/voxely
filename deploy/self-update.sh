#!/usr/bin/env bash
# Voxely – update started from the admin panel.
#
# Run as root by voxely-updater.service when Voxely writes
# /var/lib/voxely/update/request. Installs only the latest official release
# from GitHub, only if it is newer than the installed version, after checking
# SHA256SUMS (and the build attestation if the GitHub CLI is installed). Then
# refreshes the helper scripts and systemd units from the release and runs
# voxely-update (health check, automatic rollback; also updates LiveKit to the
# version the release pins). Progress goes to
# /var/lib/voxely/update/status, which the admin panel shows.
#
# Can also be run by hand:  sudo voxely-self-update
set -euo pipefail

REPO="${VOXELY_UPDATE_REPO:-strkev/voxely}"
DIR=/var/lib/voxely/update
STATUS="$DIR/status"
REQUEST="$DIR/request"

[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }
# $DIR belongs to the unprivileged voxely user, who could put symlinks there.
# Root therefore never touches it directly (a write or chown would follow the
# link to any file on the system): everything in it is done as voxely.
as_voxely() { (cd / && runuser -u voxely -- "$@"); }
as_voxely mkdir -p "$DIR"

FROM=$(/usr/local/bin/voxely version 2>/dev/null || echo none)
TO=""
BY=""

json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\n\r'; }

status() { # state step [message]
  printf '{"state":"%s","from":"%s","to":"%s","step":"%s","message":"%s","by":"%s","at":"%s"}\n' \
    "$1" "$(json_escape "$FROM")" "$(json_escape "$TO")" "$(json_escape "$2")" "$(json_escape "${3:-}")" \
    "$(json_escape "$BY")" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    | as_voxely sh -c 'umask 022; cat > "$1.tmp" && mv -f "$1.tmp" "$1"' sh "$STATUS" \
    || echo "could not write $STATUS" >&2
  echo "[$1] $2 ${3:-}"
}

fail() { status failed "${STEP:-update}" "$1"; exit 1; }
trap 'fail "unexpected error (see: journalctl -u voxely-updater)"' ERR

# The request only says which version the admin saw; what gets installed is
# decided here, from GitHub, never from the request.
WANT=""
if as_voxely test -f "$REQUEST"; then
  REQ=$(as_voxely head -c 4096 "$REQUEST" || true)
  WANT=$(printf '%s\n' "$REQ" | sed -n 's/.*"version":"\(v[0-9]*\.[0-9]*\.[0-9]*\)".*/\1/p' | head -n1)
  BY=$(printf '%s\n' "$REQ" | sed -n 's/.*"by":"\([^"]*\)".*/\1/p' | head -n1)
  as_voxely rm -f "$REQUEST"
fi

STEP="checking"
status running "$STEP" "asking GitHub for the latest release"
LATEST=$(curl -fsSL --proto '=https' --max-time 20 -H 'Accept: application/vnd.github+json' -A voxely-self-update \
  "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n1)
[[ "$LATEST" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "could not read the latest release from GitHub"
TO="$LATEST"
if [ -n "$WANT" ] && [ "$WANT" != "$LATEST" ]; then
  fail "requested $WANT, but the latest release is $LATEST – check again in the panel"
fi
if [ "$FROM" = "$LATEST" ] || [ "$(printf '%s\n%s\n' "$FROM" "$LATEST" | sort -V | tail -n1)" != "$LATEST" ]; then
  status "done" "up to date" "$FROM is already the latest release"
  exit 0
fi

case "$(uname -m)" in
  x86_64|amd64) ARCH=amd64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  *) fail "unsupported architecture $(uname -m)" ;;
esac

WORK=$(mktemp -d /root/voxely-update-XXXXXX)
cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT
cd "$WORK"

STEP="downloading"
status running "$STEP" "$LATEST for linux/$ARCH"
for f in "voxely-linux-$ARCH" voxely-deploy.tar.gz SHA256SUMS; do
  curl -fsSL --proto '=https' --max-time 300 -o "$f" "https://github.com/$REPO/releases/download/$LATEST/$f" || fail "download of $f failed"
done

STEP="verifying"
status running "$STEP" "checksums"
sha256sum -c --ignore-missing --quiet SHA256SUMS || fail "checksum mismatch – nothing was installed"
grep -q " voxely-linux-$ARCH\$" SHA256SUMS || fail "SHA256SUMS does not list the binary"
grep -q " voxely-deploy.tar.gz\$" SHA256SUMS || fail "SHA256SUMS does not list the deploy archive"
if command -v gh >/dev/null 2>&1; then
  gh attestation verify "voxely-linux-$ARCH" --repo "$REPO" >/dev/null 2>&1 \
    || fail "build attestation could not be verified – nothing was installed"
fi
chmod +x "voxely-linux-$ARCH"
NEW=$("./voxely-linux-$ARCH" version) || fail "the new binary does not run on this server"
[ "$NEW" = "$LATEST" ] || fail "binary reports $NEW instead of $LATEST"
tar -xzf voxely-deploy.tar.gz

STEP="installing"
status running "$STEP" "helper scripts and systemd units"
install -m 0755 -o root -g root deploy/update.sh /usr/local/sbin/voxely-update
install -m 0755 -o root -g root deploy/self-update.sh /usr/local/sbin/voxely-self-update
reload=0
for unit in voxely.service voxely-updater.service voxely-updater.path; do
  [ -f "deploy/systemd/$unit" ] || continue
  if ! cmp -s "deploy/systemd/$unit" "/etc/systemd/system/$unit"; then
    install -m 0644 "deploy/systemd/$unit" "/etc/systemd/system/$unit"
    reload=1
  fi
done
if [ "$reload" -eq 1 ]; then systemctl daemon-reload; fi

STEP="restarting"
status running "$STEP" "installing $LATEST and checking health"
if /usr/local/sbin/voxely-update --binary "./voxely-linux-$ARCH"; then
  # voxely-update also updates LiveKit, but a problem there is only a warning.
  LK_WANT=$(sed -n 's/^LIVEKIT_VERSION=//p' deploy/versions.env)
  LK_HAVE=$(/usr/local/bin/livekit-server --version 2>/dev/null | sed -n 's/.*version \([0-9][0-9.]*\).*/\1/p' | head -n1)
  if [ -n "$LK_HAVE" ] && [ "$(printf '%s\n%s\n' "$LK_HAVE" "$LK_WANT" | sort -V | tail -n1)" != "$LK_HAVE" ]; then
    status "done" "finished" "Voxely $LATEST is running, but LiveKit is still $LK_HAVE instead of $LK_WANT (see: journalctl -u voxely-updater)"
  else
    status "done" "finished" "Voxely $LATEST is running"
  fi
else
  fail "the new version did not start – rolled back to $FROM"
fi
