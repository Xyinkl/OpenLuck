#!/usr/bin/env bash
# Build the public static asset directory from an explicit allowlist.
#
#   bash scripts/package-static.sh [OUT_DIR]     # default: dist
#
# Pages Functions are NOT copied here. wrangler compiles ./functions separately
# and treats OUT_DIR as the static asset root:
#
#   npx wrangler pages deploy dist --project-name openluck
#
# This prevents deploying tasks/, tests/, migrations/, node_modules/ or local
# configuration when the repository root is used as the upload directory.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$ROOT/dist}"
ALLOWLIST="$ROOT/scripts/static-allowlist.txt"

if [[ "$OUT" != /* ]]; then
  OUT="$ROOT/$OUT"
fi

if [[ ! -f "$ALLOWLIST" ]]; then
  echo "allowlist not found: $ALLOWLIST" >&2
  exit 1
fi

case "$OUT" in
  "/"|"$ROOT"|"$HOME")
    echo "refusing to use a repository/system directory as output: $OUT" >&2
    exit 1
    ;;
esac

rm -rf "$OUT"
mkdir -p "$OUT"

copied=0
while IFS= read -r raw || [[ -n "$raw" ]]; do
  line="${raw%$'\r'}"
  line="$(printf '%s' "$line" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  [[ -z "$line" ]] && continue
  [[ "$line" == \#* ]] && continue

  if [[ "$line" == */* || "$line" == *..* ]]; then
    echo "allowlist entries must be plain filenames: $line" >&2
    exit 1
  fi
  if [[ ! -f "$ROOT/$line" ]]; then
    echo "allowlisted file is missing: $line" >&2
    exit 1
  fi

  cp -p "$ROOT/$line" "$OUT/$line"
  copied=$((copied + 1))
done < "$ALLOWLIST"

if [[ "$copied" -eq 0 ]]; then
  echo "allowlist is empty" >&2
  exit 1
fi

echo "packaged $copied static files into $OUT"
echo "functions/ is compiled separately by wrangler; do not copy it into dist/."