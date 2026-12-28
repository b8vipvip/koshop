#!/usr/bin/env bash
set -euxo pipefail

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd)
DEPLOY_SCRIPT="$REPO_ROOT/deploy/deploy_koshop.sh"
RUNTIME_HELPER="$REPO_ROOT/deploy/lib/seller-bff-runtime.sh"

grep -Fq 'sync_lhc_customizations "$REPO/third_party/live-helper-chat/lhc_web" "$LHC_WEB_ROOT"' "$DEPLOY_SCRIPT" || {
  echo "LHC deployment must use the data-preserving sync helper" >&2
  exit 1
}
grep -Fq 'Never delete live settings, uploads, logs, cache, or runtime data' "$RUNTIME_HELPER"
lhc_sync_function=$(sed -n '/^sync_lhc_customizations() {/,/^}/p' "$RUNTIME_HELPER")
if grep -Fq 'rsync -a --delete' <<<"$lhc_sync_function"; then
  echo "LHC runtime source sync must never use rsync --delete" >&2
  exit 1
fi
echo "verified LHC data-preserving sync contract"

command -v rsync
echo "verified rsync available"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
source_dir="$tmp/source"
destination_dir="$tmp/destination"
mkdir -p "$source_dir/modules/lhkoshopchat" "$source_dir/settings" "$source_dir/var/uploads" "$source_dir/cache/compiledtemplates"
mkdir -p "$destination_dir/modules/lhkoshopchat" "$destination_dir/settings" "$destination_dir/var/uploads" "$destination_dir/cache/compiledtemplates" "$destination_dir/cache/cacheconfig"

printf '%s\n' 'new tracked application code' > "$source_dir/modules/lhkoshopchat/public.php"
printf '%s\n' 'source settings must never replace production settings' > "$source_dir/settings/settings.ini.php"
printf '%s\n' 'source upload must never replace production upload' > "$source_dir/var/uploads/source-only.txt"
printf '%s\n' 'source cache must not be copied' > "$source_dir/cache/compiledtemplates/source-only.php"

printf '%s\n' '<?php return ["database" => "production-secret"];' > "$destination_dir/settings/settings.ini.php"
printf '%s\n' 'production upload' > "$destination_dir/var/uploads/keep.txt"
printf '%s\n' 'old compiled template cache' > "$destination_dir/cache/compiledtemplates/old.php"
printf '%s\n' 'stale runtime file remains until an explicit cleanup' > "$destination_dir/stale-runtime.php"

source "$RUNTIME_HELPER"
sync_lhc_customizations "$source_dir" "$destination_dir" "$(id -un)" "$(id -gn)"

grep -Fq 'new tracked application code' "$destination_dir/modules/lhkoshopchat/public.php"
grep -Fq 'production-secret' "$destination_dir/settings/settings.ini.php"
grep -Fq 'production upload' "$destination_dir/var/uploads/keep.txt"
test ! -e "$destination_dir/var/uploads/source-only.txt"
test ! -e "$destination_dir/cache/compiledtemplates/old.php"
test ! -e "$destination_dir/cache/compiledtemplates/source-only.php"
test -f "$destination_dir/stale-runtime.php"

echo "PASS LHC source deploy updates code, preserves settings/uploads/runtime files and clears only compiled caches."
