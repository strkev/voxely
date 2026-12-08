#!/bin/sh
# Downloads the pinned frontend build tools into .tools/bin and verifies them
# against the checksums in deploy/versions.env. Used by CI and `make tools`.
# Checksums are pinned for linux-x64; on other platforms install esbuild and
# tailwindcss yourself (e.g. Homebrew) at the versions in deploy/versions.env.
set -eu
cd "$(dirname "$0")/.."
. ./deploy/versions.env

BIN="$PWD/.tools/bin"
mkdir -p "$BIN"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) ;;
  *) echo "pinned checksums exist for linux-x64 only – install esbuild $ESBUILD_VERSION and tailwindcss $TAILWIND_VERSION manually" >&2; exit 1 ;;
esac

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

if ! "$BIN/esbuild" --version 2>/dev/null | grep -qx "$ESBUILD_VERSION"; then
  curl -fsSL --proto '=https' -o "$tmp/esbuild.tgz" \
    "https://registry.npmjs.org/@esbuild/linux-x64/-/linux-x64-${ESBUILD_VERSION}.tgz"
  got="sha512-$(openssl dgst -sha512 -binary "$tmp/esbuild.tgz" | openssl base64 -A)"
  [ "$got" = "$ESBUILD_INTEGRITY_LINUX_X64" ] || { echo "esbuild checksum mismatch" >&2; exit 1; }
  tar -xzf "$tmp/esbuild.tgz" -C "$tmp" package/bin/esbuild
  install -m 0755 "$tmp/package/bin/esbuild" "$BIN/esbuild"
fi

if ! "$BIN/tailwindcss" --help 2>/dev/null | head -n1 | grep -q "v$TAILWIND_VERSION"; then
  curl -fsSL --proto '=https' -o "$tmp/tailwindcss" \
    "https://github.com/tailwindlabs/tailwindcss/releases/download/v${TAILWIND_VERSION}/tailwindcss-linux-x64"
  echo "$TAILWIND_SHA256_LINUX_X64  $tmp/tailwindcss" | sha256sum -c --quiet - || { echo "tailwindcss checksum mismatch" >&2; exit 1; }
  install -m 0755 "$tmp/tailwindcss" "$BIN/tailwindcss"
fi

echo "esbuild $("$BIN/esbuild" --version), $("$BIN/tailwindcss" --help | head -n1) in $BIN"
