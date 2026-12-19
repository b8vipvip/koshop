#!/usr/bin/env bash
set -euxo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DEPLOY_SCRIPT="$REPO_ROOT/deploy/deploy_koshop.sh"
EXPECTED="rsync -a --delete --exclude='/settings/settings.ini.php'"

grep -Fq "$EXPECTED" "$DEPLOY_SCRIPT" || { echo "LHC deployment must preserve the production-only settings.ini.php" >&2; exit 1; }
echo "verified deployment exclude rule"

command -v rsync
echo "verified rsync available"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
source_dir="$tmp/source"
destination_dir="$tmp/destination"
mkdir -p "$source_dir/settings" "$destination_dir/settings"
printf '%s\n' '<?php return ["source" => true];' > "$source_dir/index.php"
printf '%s\n' 'new tracked application code' > "$source_dir/app.php"
printf '%s\n' 'stale old tracked application code from a previous deployment' > "$destination_dir/app.php"
printf '%s\n' 'stale tracked file' > "$destination_dir/stale.php"
printf '%s\n' '<?php return ["database" => "production-secret"];' > "$destination_dir/settings/settings.ini.php"

rsync -av --delete --exclude='/settings/settings.ini.php' "$source_dir/" "$destination_dir/"
echo "verified rsync command completed"
find "$destination_dir" -maxdepth 3 -type f -print

grep -Fq 'production-secret' "$destination_dir/settings/settings.ini.php"
grep -Fq 'new tracked application code' "$destination_dir/app.php"
test ! -e "$destination_dir/stale.php"

echo "PASS LHC deployment preserves production settings while replacing tracked files."
