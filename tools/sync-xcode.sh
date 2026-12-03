#!/bin/sh
# Copy extension/ into the Xcode Resources folder Safari loads, then verify.
#   tools/sync-xcode.sh        sync and verify
#   tools/sync-xcode.sh -n     dry run: show what would change
set -e
cd "$(dirname "$0")/.."
DST="xcode/GPC Check/GPC Check Extension/Resources"
[ -d "$DST" ] || { echo "missing: $DST" >&2; exit 1; }
if [ "$1" = "-n" ]; then
  rsync -acni --delete --exclude .DS_Store extension/ "$DST/"
  exit 0
fi
NEW=$(rsync -acni --exclude .DS_Store --ignore-existing extension/ "$DST/" | awk '$1 ~ /^>f\+/ {print $2}')
rsync -ac --delete --exclude .DS_Store extension/ "$DST/"
diff -rq -x .DS_Store extension "$DST"
echo "in sync"
if [ -n "$NEW" ]; then
  echo "New files: add to Xcode group 'GPC Check Extension > Resources' (target: GPC Check Extension):"
  echo "$NEW" | sed 's/^/  /'
fi
