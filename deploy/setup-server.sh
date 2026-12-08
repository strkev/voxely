#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────────────────
# Voxely – fresh server installation (Debian 12+/Ubuntu 22.04+, amd64/arm64)
#
# Installs and configures, idempotently:
#   • PostgreSQL (local, unix-socket peer auth – no database password at all)
#   • LiveKit SFU (pinned release, SHA-256 verified, bound to 127.0.0.1)
#   • Voxely (single Go binary: API, realtime hub, frontend, automatic HTTPS)
#   • hardened systemd units, firewall (ufw), `voxely-admin` CLI wrapper
#
# Usage (as root, from a checkout or an unpacked release archive):
#   sudo ./deploy/setup-server.sh --domain voxely.example.com --email admin@example.com \
#        [--binary ./voxely-linux-amd64] [--invite-code CODE] [--open-registration]
#
# The domain's A/AAAA record must already point to this server (Let's Encrypt).
# If an old Node/Docker installation exists, run deploy/cleanup-legacy.sh first.
# ──────────────────────────────────────────────────────────────────────────────
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=versions.env
. "$SCRIPT_DIR/versions.env"

DOMAIN=""
EMAIL=""
BINARY=""
INVITE_CODE=""
OPEN_REGISTRATION=0

red() { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
die() { red "error: $*" >&2; exit 1; }

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit "${1:-0}"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --binary) BINARY="${2:-}"; shift 2 ;;
    --invite-code) INVITE_CODE="${2:-}"; shift 2 ;;
    --open-registration) OPEN_REGISTRATION=1; shift ;;
    -h|--help) usage 0 ;;
    *) red "unknown option: $1"; usage 2 ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
[ -n "$DOMAIN" ] || die "--domain is required"
[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "invalid domain: $DOMAIN"
[ -n "$EMAIL" ] || die "--email is required (Let's Encrypt account / expiry notices)"
command -v apt-get >/dev/null || die "only Debian/Ubuntu (apt) is supported"
command -v systemctl >/dev/null || die "systemd is required"

case "$(uname -m)" in
  x86_64|amd64) ARCH=amd64; LK_SHA="$LIVEKIT_SHA256_AMD64" ;;
  aarch64|arm64) ARCH=arm64; LK_SHA="$LIVEKIT_SHA256_ARM64" ;;
  *) die "unsupported architecture $(uname -m)" ;;
esac

if [ -z "$BINARY" ]; then
  for cand in "$SCRIPT_DIR/../voxely-linux-$ARCH" "$SCRIPT_DIR/../voxely" "$SCRIPT_DIR/../bin/voxely-linux-$ARCH"; do
    [ -f "$cand" ] && BINARY="$cand" && break
  done
fi
[ -n "$BINARY" ] && [ -f "$BINARY" ] || die "Voxely binary not found – pass --binary (build with 'make release' or download a GitHub release)"

for port in 80 443; do
  if [ -n "$(ss -ltnH "sport = :$port" 2>/dev/null)" ]; then
    owner=$(ss -ltnpH "sport = :$port" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | head -n1)
    [ "$owner" = "voxely" ] || die "port $port is in use by '${owner:-unknown}' – run deploy/cleanup-legacy.sh first"
  fi
done

rand_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

# ── packages ─────────────────────────────────────────────────────────────────
step "Installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends postgresql ufw ca-certificates curl tar iproute2 >/dev/null
systemctl enable --now postgresql >/dev/null

# ── users ────────────────────────────────────────────────────────────────────
step "Creating system users"
for u in voxely livekit; do
  id "$u" >/dev/null 2>&1 || useradd --system --home-dir /nonexistent --no-create-home --shell /usr/sbin/nologin "$u"
done

# ── PostgreSQL ───────────────────────────────────────────────────────────────
step "Configuring PostgreSQL (peer authentication over the local socket)"
[ "$(runuser -u postgres -- psql -qtAc "SELECT 1 FROM pg_roles WHERE rolname='voxely'")" = 1 ] \
  || runuser -u postgres -- psql -qc "CREATE ROLE voxely LOGIN"
[ "$(runuser -u postgres -- psql -qtAc "SELECT 1 FROM pg_database WHERE datname='voxely'")" = 1 ] \
  || runuser -u postgres -- psql -qc "CREATE DATABASE voxely OWNER voxely"
# PostgreSQL must not listen on the network.
PGCONF=$(runuser -u postgres -- psql -qtAc "SHOW config_file")
if ! grep -qE "^\s*listen_addresses\s*=\s*'localhost'" "$PGCONF"; then
  sed -i -E "s/^\s*#?\s*listen_addresses\s*=.*/listen_addresses = 'localhost'/" "$PGCONF"
  systemctl restart postgresql
fi
DATABASE_URL="postgres:///voxely?host=/var/run/postgresql"

# ── LiveKit ──────────────────────────────────────────────────────────────────
step "Installing LiveKit $LIVEKIT_VERSION"
if [[ "$(/usr/local/bin/livekit-server --version 2>/dev/null)" != *"$LIVEKIT_VERSION"* ]]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  url="https://github.com/livekit/livekit/releases/download/v${LIVEKIT_VERSION}/livekit_${LIVEKIT_VERSION}_linux_${ARCH}.tar.gz"
  curl -fsSL --proto '=https' --tlsv1.2 -o "$tmp/lk.tgz" "$url"
  echo "$LK_SHA  $tmp/lk.tgz" | sha256sum -c --quiet - || die "LiveKit checksum mismatch – aborting"
  tar -xzf "$tmp/lk.tgz" -C "$tmp" livekit-server
  install -m 0755 -o root -g root "$tmp/livekit-server" /usr/local/bin/livekit-server
fi

install -d -m 0750 -o root -g livekit /etc/livekit
if [ ! -f /etc/livekit/livekit.yaml ]; then
  LK_KEY="vx$(rand_hex 8)"
  LK_SECRET="$(rand_hex 32)"
  cat > /etc/livekit/livekit.yaml <<EOF
# Generated by setup-server.sh – LiveKit only listens on localhost for
# signalling (Voxely proxies /rtc). Media flows over 7881/tcp and UDP.
port: 7880
bind_addresses: ["127.0.0.1"]
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 60000
  use_external_ip: true
keys:
  $LK_KEY: $LK_SECRET
room:
  empty_timeout: 300
  departure_timeout: 20
logging:
  level: info
EOF
  chown root:livekit /etc/livekit/livekit.yaml
  chmod 0640 /etc/livekit/livekit.yaml
else
  LK_KEY=$(sed -n '/^keys:/{n;s/^ *\([^:]*\):.*/\1/p}' /etc/livekit/livekit.yaml)
  LK_SECRET=$(sed -n '/^keys:/{n;s/^ *[^:]*: *//p}' /etc/livekit/livekit.yaml)
fi

# ── Voxely ───────────────────────────────────────────────────────────────────
step "Installing Voxely"
install -m 0755 -o root -g root "$BINARY" /usr/local/bin/voxely
/usr/local/bin/voxely version

install -d -m 0750 -o root -g voxely /etc/voxely
if [ ! -f /etc/voxely/voxely.env ]; then
  if [ -z "$INVITE_CODE" ] && [ "$OPEN_REGISTRATION" -eq 0 ]; then
    INVITE_CODE="$(rand_hex 10)"
  fi
  cat > /etc/voxely/voxely.env <<EOF
# Voxely configuration – see README.md ("Konfiguration"). Restart after edits:
#   systemctl restart voxely
VOXELY_ENV=production
VOXELY_DOMAIN=$DOMAIN
VOXELY_ACME_EMAIL=$EMAIL
VOXELY_TLS_CACHE_DIR=/var/lib/voxely/acme
DATABASE_URL=$DATABASE_URL
LIVEKIT_API_KEY=$LK_KEY
LIVEKIT_API_SECRET=$LK_SECRET
LIVEKIT_INTERNAL_URL=http://127.0.0.1:7880
# Comma separated; empty = open registration
INVITE_CODES=$INVITE_CODE
EOF
  chown root:voxely /etc/voxely/voxely.env
  chmod 0640 /etc/voxely/voxely.env
else
  green "keeping existing /etc/voxely/voxely.env"
  INVITE_CODE=$(sed -n 's/^INVITE_CODES=//p' /etc/voxely/voxely.env)
fi

# Admin wrapper: runs the CLI as the service user with the service config.
cat > /usr/local/bin/voxely-admin <<'EOF'
#!/bin/sh
# Internal administration for Voxely (not reachable over the network).
#   voxely-admin users list | users export <name> [file] | users delete <name> | users logout <name> | sessions purge
[ "$(id -u)" -eq 0 ] || { echo "run with sudo" >&2; exit 1; }
exec runuser -u voxely -- sh -c 'set -a; . /etc/voxely/voxely.env; set +a; exec /usr/local/bin/voxely admin "$@"' voxely-admin "$@"
EOF
chmod 0755 /usr/local/bin/voxely-admin

# Update helper (also used by the GitHub deploy workflow via a narrow sudoers rule).
install -m 0755 -o root -g root "$SCRIPT_DIR/update.sh" /usr/local/sbin/voxely-update

# ── systemd ──────────────────────────────────────────────────────────────────
step "Installing systemd units"
install -m 0644 "$SCRIPT_DIR/systemd/livekit.service" /etc/systemd/system/livekit.service
install -m 0644 "$SCRIPT_DIR/systemd/voxely.service" /etc/systemd/system/voxely.service
systemctl daemon-reload
systemctl enable --now livekit >/dev/null
systemctl enable voxely >/dev/null
systemctl restart voxely

# ── firewall ─────────────────────────────────────────────────────────────────
step "Configuring firewall (ufw)"
ufw --force default deny incoming >/dev/null
ufw --force default allow outgoing >/dev/null
ufw allow 22/tcp comment 'SSH' >/dev/null
ufw allow 80/tcp comment 'Voxely HTTP (ACME + redirect)' >/dev/null
ufw allow 443/tcp comment 'Voxely HTTPS' >/dev/null
ufw allow 7881/tcp comment 'LiveKit media (TCP fallback)' >/dev/null
ufw allow 50000:60000/udp comment 'LiveKit media (UDP)' >/dev/null
ufw --force enable >/dev/null

# ── health ───────────────────────────────────────────────────────────────────
step "Waiting for Voxely"
for _ in $(seq 1 30); do
  if /usr/local/bin/voxely healthcheck >/dev/null 2>&1; then break; fi
  sleep 1
done
/usr/local/bin/voxely healthcheck || { journalctl -u voxely -n 50 --no-pager; die "Voxely did not become healthy"; }

green "
Voxely is running: https://$DOMAIN
  (the first HTTPS request may take a few seconds while the certificate is issued)

  Invite code:   ${INVITE_CODE:-<open registration>}
  Config:        /etc/voxely/voxely.env, /etc/livekit/livekit.yaml
  Logs:          journalctl -u voxely -f   |   journalctl -u livekit -f
  Admin:         sudo voxely-admin users list
  Update:        sudo voxely-update --binary ./voxely-linux-$ARCH
"
