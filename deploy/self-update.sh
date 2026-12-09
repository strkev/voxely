#!/usr/bin/env bash
# Voxely – update started from the admin panel.
#
# Run as root by voxely-updater.service when Voxely writes
# /var/lib/voxely/update/request. Installs only the latest official release
# from GitHub, only if it is newer than the installed version, after checking
# SHA256SUMS (and the build attestation if the GitHub CLI is installed). Then
# refreshes the helper scripts and systemd units from the release and runs
# voxely-update (health check, automatic rollback). Progress goes to
# /var/lib/voxely/update/status, which the admin panel shows.
#
# Can also be run by hand:  sudo voxely-self-update
set -euo pipefail

REPO="${VOXELY_UPDATE_REPO:-strkev/voxely}"
DIR=/var/lib/voxely/update
STATUS="$DIR/status"
REQUEST="$DIR/request"

[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }
mkdir -p "$DIR"

FROM=$(/usr/local/bin/voxely version 2>/dev/null || echo none)
TO=""
BY=""

json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\n\r'; }

status() { # state step [message]
  local tmp="$STATUS.tmp"
  printf '{"state":"%s","from":"%s","to":"%s","step":"%s","message":"%s","by":"%s","at":"%s"}\n' \
    "$1" "$(json_escape "$FROM")" "$(json_escape "$TO")" "$(json_escape "$2")" "$(json_escape "${3:-}")" \
    "$(json_escape "$BY")" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$tmp"
  chown voxely:voxely "$tmp" 2>/dev/null || true
  chmod 0644 "$tmp"
  mv -f "$tmp" "$STATUS"
  echo "[$1] $2 ${3:-}"
}

fail() { status failed "${STEP:-update}" "$1"; exit 1; }
trap 'fail "unexpected error (see: journalctl -u voxely-updater)"' ERR

# The request only says which version the admin saw; what gets installed is
# decided here, from GitHub, never from the request.
WANT=""
if [ -f "$REQUEST" ]; then
  WANT=$(sed -n 's/.*"version":"\(v[0-9]*\.[0-9]*\.[0-9]*\)".*/\1/p' "$REQUEST" | head -n1)
  BY=$(sed -n 's/.*"by":"\([^"]*\)".*/\1/p' "$REQUEST" | head -n1)
  rm -f "$REQUEST"
fi

STEP="checking"
status running "$STEP" "asking GitHub for the latest release"
LATEST=$(curl -fsSL --max-time 20 -H 'Accept: application/vnd.github+json' -A voxely-self-update \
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
  curl -fsSL --max-time 300 -o "$f" "https://github.com/$REPO/releases/download/$LATEST/$f" || fail "download of $f failed"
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
  status "done" "finished" "Voxely $LATEST is running"
else
  fail "the new version did not start – rolled back to $FROM"
fi
