#!/bin/sh
# Verifies every vendored third-party file against vendor/CHECKSUMS.
# Regenerate after a deliberate update (see README, "Frontend-Abhängigkeiten").
set -eu
cd "$(dirname "$0")/.."
if command -v sha256sum >/dev/null 2>&1; then SHA="sha256sum"; else SHA="shasum -a 256"; fi
$SHA -c --quiet vendor/CHECKSUMS || { echo "vendored files do not match vendor/CHECKSUMS" >&2; exit 1; }
# No unlisted files may sneak in.
listed=$(sed 's/^[0-9a-f]*  //' vendor/CHECKSUMS | sort)
actual=$(find vendor/pkgs public/vendor public/fonts -type f | sort)
if [ "$listed" != "$actual" ]; then
  echo "vendor tree differs from vendor/CHECKSUMS:" >&2
  printf "%s\n" "$listed" > /tmp/vx-listed.$$; printf "%s\n" "$actual" > /tmp/vx-actual.$$
  diff /tmp/vx-listed.$$ /tmp/vx-actual.$$ >&2 || true; rm -f /tmp/vx-listed.$$ /tmp/vx-actual.$$
  exit 1
fi
