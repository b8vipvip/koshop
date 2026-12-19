#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DEPLOY_SCRIPT="$REPO_ROOT/deploy/deploy_koshop.sh"
EXPECTED="rsync -a --delete --exclude='/settings/settings.ini.php'"

if ! grep -Fq "$EXPECTED" "$DEPLOY_SCRIPT"; then
  echo "LHC deployment must preserve the production-only settings.ini.php" >&2
  exit 1
fi

if ! command -v rsync >/dev/null 2>&1; then
  echo "rsync is required for the deployment safety regression" >&2
  exit 1
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
source_dir="$tmp/source"
destination_dir="$tmp/destination"
mkdir -p "$source_dir/settings" "$destination_dir/settings"
printf '%s\n' '<?php return ["source" => true];' > "$source_dir/index.php"
printf '%s\n' 'new tracked application code' > "$source_dir/app.php"
printf '%s\n' 'old tracked application code' > "$destination_dir/app.php"
printf '%s\n' 'stale tracked file' > "$destination_dir/stale.php"
printf '%s\n' '<?php return ["database" => "production-secret"];' > "$destination_dir/settings/settings.ini.php"

rsync -a --delete --exclude='/settings/settings.ini.php' "$source_dir/" "$destination_dir/"

grep -Fq 'production-secret' "$destination_dir/settings/settings.ini.php"
grep -Fq 'new tracked application code' "$destination_dir/app.php"
test ! -e "$destination_dir/stale.php"

echo "PASS LHC deployment preserves production settings while replacing tracked files."
