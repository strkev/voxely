#!/bin/sh
# Frontend tests (encryption and audio helpers) in Node, without npm:
# esbuild bundles each tests/*.test.ts, node's built-in test runner runs them.
# The Argon2id module comes from the frontend build, so build first:
#   ./web/build.sh prod && ./web/tests/run.sh
set -eu
cd "$(dirname "$0")/.."
ESBUILD=${ESBUILD:-esbuild}
command -v "$ESBUILD" >/dev/null 2>&1 || ESBUILD=../.tools/bin/esbuild
ls -d dist/vendor/kdf-* >/dev/null 2>&1 || { echo "web/dist has no Argon2id module: run ./web/build.sh first" >&2; exit 1; }
KDF_DIR=$(cd dist && ls -d vendor/kdf-* | head -n 1)
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
# shellcheck disable=SC2046
"$ESBUILD" $(ls tests/*.test.ts) --bundle --platform=node --format=esm --target=node20 \
  --outdir="$OUT" --out-extension:.js=.mjs --tsconfig=tsconfig.json \
  --alias:livekit-client=./tests/stubs/livekit-client.ts \
  --define:__KDF_WORKER_URL__=\"/"$KDF_DIR"/kdf.worker.js\" \
  --define:process.env.NODE_ENV=\"production\" --log-level=warning
VOXELY_DIST="$PWD/dist" node --test --test-force-exit "$OUT"/*.test.mjs
