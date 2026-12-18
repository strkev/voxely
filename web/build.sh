#!/bin/sh
# Builds the Voxely frontend into web/dist (embedded into the Go binary).
#
# No npm, no node_modules: third-party code is vendored in web/vendor/pkgs
# (pinned, checksummed – see vendor/CHECKSUMS) and bundled by esbuild.
# CSS is compiled by the Tailwind CSS standalone CLI.
#
#   ./build.sh            production build (minified)
#   ./build.sh dev        development build (sourcemaps, not minified)
#   ./build.sh watch      development build + rebuild on change
#
# Tools: ESBUILD (default: esbuild in PATH), TAILWIND (default: tailwindcss in PATH)
set -eu
cd "$(dirname "$0")"

MODE="${1:-prod}"
ESBUILD="${ESBUILD:-esbuild}"
TAILWIND="${TAILWIND:-tailwindcss}"
OUT=dist

command -v "$ESBUILD" >/dev/null 2>&1 || { echo "esbuild not found (set ESBUILD=/path/to/esbuild or run 'make tools')" >&2; exit 1; }
command -v "$TAILWIND" >/dev/null 2>&1 || { echo "tailwindcss not found (set TAILWIND=/path/to/tailwindcss or run 'make tools')" >&2; exit 1; }

# Verify vendored packages before bundling them.
sh ./vendor/verify.sh

LIVEKIT_VERSION=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' vendor/pkgs/livekit-client/package.json | head -n1)
WORKER_PATH="/vendor/livekit-${LIVEKIT_VERSION}/e2ee.worker.mjs"

if [ "$MODE" != watch ]; then
  rm -rf "$OUT"
fi
mkdir -p "$OUT/assets" "$OUT/vendor/livekit-${LIVEKIT_VERSION}"
touch "$OUT/.keep"
cp -R public/. "$OUT/"
cp index.html "$OUT/index.html"
cp vendor/pkgs/livekit-client/dist/livekit-client.e2ee.worker.mjs "$OUT$WORKER_PATH"

# Argon2id for browser-side password stretching: Go compiled to WebAssembly
# (same golang.org/x/crypto/argon2 as the server, no third-party JS crypto).
# Served from a directory named after the content hash, so it can be cached.
command -v go >/dev/null 2>&1 || { echo "go not found (needed for the Argon2id WebAssembly module)" >&2; exit 1; }
KDF_TMP=$(mktemp -d)
(cd .. && GOOS=js GOARCH=wasm go build -trimpath -ldflags="-s -w" -o "$KDF_TMP/argon2.wasm" ./web/wasm/argon2)
GOROOT_DIR=$(go env GOROOT)
if [ -f "$GOROOT_DIR/lib/wasm/wasm_exec.js" ]; then cp "$GOROOT_DIR/lib/wasm/wasm_exec.js" "$KDF_TMP/"; else cp "$GOROOT_DIR/misc/wasm/wasm_exec.js" "$KDF_TMP/"; fi
cp wasm/argon2/kdf.worker.js "$KDF_TMP/"
if command -v sha256sum >/dev/null 2>&1; then SHA="sha256sum"; else SHA="shasum -a 256"; fi
KDF_HASH=$(cat "$KDF_TMP/argon2.wasm" "$KDF_TMP/wasm_exec.js" "$KDF_TMP/kdf.worker.js" | $SHA | cut -c1-12)
KDF_DIR="/vendor/kdf-$KDF_HASH"
rm -rf "$OUT/vendor"/kdf-*
mkdir -p "$OUT$KDF_DIR"
cp "$KDF_TMP"/* "$OUT$KDF_DIR/"
rm -rf "$KDF_TMP"

# RNNoise for the AudioWorklet (src/worklets/rnnoise.worklet.ts): the worklet
# scope cannot run the package's loader, so the WebAssembly module embedded in
# it (base64, already verified with the package) is written out as a file.
RN_TMP=$(mktemp -d)
RN_PKG=vendor/pkgs/@shiguredo/rnnoise-wasm
grep -o 'AGFzbQ[A-Za-z0-9+/=]*' "$RN_PKG/dist/rnnoise.js" | base64 -d > "$RN_TMP/rnnoise.wasm" 2>/dev/null \
  || grep -o 'AGFzbQ[A-Za-z0-9+/=]*' "$RN_PKG/dist/rnnoise.js" | base64 -D > "$RN_TMP/rnnoise.wasm"
[ "$(head -c 4 "$RN_TMP/rnnoise.wasm" | od -An -tx1 | tr -d ' ')" = 0061736d ] || { echo "rnnoise.wasm: no WebAssembly module found" >&2; exit 1; }
cp "$RN_PKG/LICENSE" "$RN_TMP/LICENSE"
"$ESBUILD" src/worklets/rnnoise.worklet.ts --bundle --format=esm --target=es2022 --minify \
  --outfile="$RN_TMP/worklet.js" --log-level=warning --legal-comments=none
RN_HASH=$(cat "$RN_TMP/rnnoise.wasm" "$RN_TMP/worklet.js" | $SHA | cut -c1-12)
RN_DIR="/vendor/rnnoise-$RN_HASH"
rm -rf "$OUT/vendor"/rnnoise-*
mkdir -p "$OUT$RN_DIR"
cp "$RN_TMP"/* "$OUT$RN_DIR/"
rm -rf "$RN_TMP"

# Literal quotes in --define values are intended (esbuild expects JS string literals).
# shellcheck disable=SC2089
COMMON="src/main.tsx --bundle --splitting --format=esm --platform=browser --target=es2022
  --outdir=$OUT/assets --entry-names=app --chunk-names=chunk-[hash] --asset-names=asset-[hash]
  --jsx=automatic --jsx-import-source=preact --tsconfig=tsconfig.json
  --alias:react=preact/compat --alias:react-dom=preact/compat
  --alias:react/jsx-runtime=preact/jsx-runtime
  --define:__E2EE_WORKER_URL__=\"$WORKER_PATH\"
  --define:__KDF_WORKER_URL__=\"$KDF_DIR/kdf.worker.js\"
  --define:__RNNOISE_DIR__=\"$RN_DIR\"
  --log-level=warning --charset=utf8 --legal-comments=linked"

export NODE_PATH="$PWD/vendor/pkgs"

case "$MODE" in
  prod|production)
    # shellcheck disable=SC2086,SC2090
    "$ESBUILD" $COMMON --minify --define:process.env.NODE_ENV=\"production\"
    "$TAILWIND" -i src/styles/app.css -o "$OUT/assets/app.css" --minify
    # Pre-compress text/wasm assets once at build time; the server sends the .gz
    # variant to browsers that accept gzip (kept only if it saves >10 %).
    find "$OUT" -type f \( -name '*.js' -o -name '*.mjs' -o -name '*.css' -o -name '*.wasm' \
      -o -name '*.json' -o -name '*.svg' -o -name '*.tflite' -o -name '*.txt' \) -size +1k |
    while IFS= read -r f; do
      gzip -9 -n -c "$f" > "$f.gz"
      if [ $(( $(wc -c < "$f.gz") * 10 )) -gt $(( $(wc -c < "$f") * 9 )) ]; then rm -f "$f.gz"; fi
    done
    ;;
  dev)
    # shellcheck disable=SC2086,SC2090
    "$ESBUILD" $COMMON --sourcemap --define:process.env.NODE_ENV=\"development\"
    "$TAILWIND" -i src/styles/app.css -o "$OUT/assets/app.css"
    ;;
  watch)
    "$TAILWIND" -i src/styles/app.css -o "$OUT/assets/app.css" --watch=always &
    TW=$!
    trap 'kill $TW 2>/dev/null' EXIT INT TERM
    # shellcheck disable=SC2086,SC2090
    "$ESBUILD" $COMMON --sourcemap --define:process.env.NODE_ENV=\"development\" --watch=forever
    ;;
  *)
    echo "usage: $0 [prod|dev|watch]" >&2
    exit 2
    ;;
esac
echo "frontend built into web/$OUT"
