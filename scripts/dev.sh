#!/bin/sh
# Local development: LiveKit (127.0.0.1:7880) + Voxely (http://localhost:8080)
# with the frontend served from web/dist (rebuilt on change).
#
# Needs: go, esbuild, tailwindcss, livekit-server and a PostgreSQL database.
# Settings live in .env.development (created on first run, git-ignored).
set -eu
cd "$(dirname "$0")/.."

ENV_FILE=.env.development
if [ ! -f "$ENV_FILE" ]; then
  secret=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  cat > "$ENV_FILE" <<EOT
VOXELY_ENV=development
VOXELY_HTTP_ADDR=127.0.0.1:8080
VOXELY_PUBLIC_ORIGIN=http://localhost:8080
VOXELY_WEB_DIR=web/dist
DATABASE_URL=postgres://voxely@127.0.0.1:5432/voxely?sslmode=disable
LIVEKIT_API_KEY=dev_$(head -c 6 /dev/urandom | od -An -tx1 | tr -d ' \n')
LIVEKIT_API_SECRET=$secret
LIVEKIT_INTERNAL_URL=http://127.0.0.1:7880
EOT
  echo "created $ENV_FILE – adjust DATABASE_URL if needed"
fi
set -a
# shellcheck disable=SC1090
. "./$ENV_FILE"
set +a

mkdir -p .dev
cat > .dev/livekit.yaml <<EOT
port: 7880
bind_addresses: ["127.0.0.1"]
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 50100
  use_external_ip: false
  node_ip: 127.0.0.1
keys:
  $LIVEKIT_API_KEY: $LIVEKIT_API_SECRET
webhook:
  api_key: $LIVEKIT_API_KEY
  urls:
    - http://127.0.0.1:8080/api/livekit/webhook
logging:
  level: warn
EOT

pids=""
cleanup() { for p in $pids; do kill "$p" 2>/dev/null || true; done; }
trap cleanup EXIT INT TERM

livekit-server --config .dev/livekit.yaml &
pids="$pids $!"

./web/build.sh dev
go build -o .dev/voxely ./cmd/voxely
./web/build.sh watch >/dev/null 2>&1 &
pids="$pids $!"

./.dev/voxely serve
