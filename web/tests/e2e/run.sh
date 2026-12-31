#!/bin/sh
# Browser tests of whole calls and of chats (side by side). Starts LiveKit and Voxely on ports of their
# own, and stops them again. Needs a built binary, PostgreSQL and Chrome:
#   make build && VOXELY_E2E_DATABASE_URL=postgres://… ./web/tests/e2e/run.sh
# The database gets test accounts; use one of its own.
set -eu
cd "$(dirname "$0")/../../.."
: "${VOXELY_E2E_DATABASE_URL:?set VOXELY_E2E_DATABASE_URL to an empty test database}"
BIN=${VOXELY_BIN:-bin/voxely}
[ -x "$BIN" ] || { echo "$BIN not found: run make build first" >&2; exit 1; }
LIVEKIT=${LIVEKIT:-livekit-server}
command -v "$LIVEKIT" >/dev/null 2>&1 || LIVEKIT=.tools/bin/livekit-server
command -v "$LIVEKIT" >/dev/null 2>&1 || { echo "livekit-server not found" >&2; exit 1; }

WORK_DIR=${E2E_DIR:-$(mktemp -d)}
mkdir -p "$WORK_DIR"
KEY=e2e_key SECRET=e2e-secret-only-for-tests-on-this-machine
cat > "$WORK_DIR/livekit.yaml" <<EOF
port: 27880
bind_addresses: ["127.0.0.1"]
rtc: {tcp_port: 27881, port_range_start: 52000, port_range_end: 52100, use_external_ip: false, node_ip: 127.0.0.1}
keys: {$KEY: $SECRET}
webhook: {api_key: $KEY, urls: ["http://127.0.0.1:28080/api/livekit/webhook"]}
logging: {level: warn}
EOF
PIDS=
# Asked nicely, LiveKit waits for running calls and keeps its ports for the next run.
trap 'kill -9 $PIDS 2>/dev/null || true' EXIT
"$LIVEKIT" --config "$WORK_DIR/livekit.yaml" >"$WORK_DIR/livekit.log" 2>&1 &
LIVEKIT_PID=$!
PIDS=$LIVEKIT_PID
case $BIN in /*) ;; *) BIN=$PWD/$BIN ;; esac
export VOXELY_TRUST_PROXY=true # every page says who it is (browser.mjs)
export VOXELY_BIN="$BIN" DATABASE_URL="$VOXELY_E2E_DATABASE_URL" VOXELY_ENV=development
export VOXELY_PUBLIC_ORIGIN=http://localhost:28080 ORIGIN=http://localhost:28080 INVITE_CODE=E2ECODE1 WORK_DIR LIVEKIT_PID
VOXELY_HTTP_ADDR=127.0.0.1:28080 INVITE_CODES=$INVITE_CODE LIVEKIT_API_KEY=$KEY LIVEKIT_API_SECRET=$SECRET \
  LIVEKIT_INTERNAL_URL=http://127.0.0.1:27880 "$BIN" >"$WORK_DIR/voxely.log" 2>&1 &
PIDS="$PIDS $!"
i=0
until curl -fs -o /dev/null "$ORIGIN/" && curl -fs -o /dev/null http://127.0.0.1:27880/; do
  i=$((i + 1))
  [ $i -lt 60 ] || { echo "servers did not start, see $WORK_DIR" >&2; tail -n 20 "$WORK_DIR"/*.log >&2; exit 1; }
  sleep 0.25
done
if ! node --test --test-timeout=240000 web/tests/e2e/calls.mjs web/tests/e2e/chats.mjs; then
  echo "logs and screenshots: $WORK_DIR" >&2
  exit 1
fi
