#!/usr/bin/env bash
set -euxo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
source "$REPO_ROOT/deploy/lib/seller-bff-runtime.sh"

DEPLOY_SCRIPT="$REPO_ROOT/deploy/deploy_koshop.sh"
SERVICE_UNIT="$REPO_ROOT/deploy/systemd/koshop-seller-bff.service"
grep -Fq 'source "$REPO/deploy/lib/seller-bff-runtime.sh"' "$DEPLOY_SCRIPT"
grep -Fq 'assert_seller_bff_runtime_paths "$DEPLOY_ROOT"' "$DEPLOY_SCRIPT"
grep -Fq 'sync_seller_bff_artifacts "$REPO" "$DEPLOY_ROOT"' "$DEPLOY_SCRIPT"
grep -Fq 'prepare_seller_bff_state_dir /var/lib/koshop-seller-bff' "$DEPLOY_SCRIPT"
grep -Fq 'install -m 644 "$REPO/deploy/systemd/koshop-seller-bff.service" /etc/systemd/system/koshop-seller-bff.service' "$DEPLOY_SCRIPT"
grep -Fq 'systemctl daemon-reload' "$DEPLOY_SCRIPT"
grep -Fq 'SELLER_BFF_HEALTH_TOKEN' "$DEPLOY_SCRIPT"
grep -Fq 'KOSHOP_SELLER_OPERATOR_MAP' "$DEPLOY_SCRIPT"
grep -Fq 'health?deep=1' "$DEPLOY_SCRIPT"
grep -Fq 'curl --config "$health_header_file" --fail --silent --show-error --max-time 15' "$DEPLOY_SCRIPT"
grep -Fq 'health_header_file=$(mktemp /run/koshop-health-header.XXXXXX)' "$DEPLOY_SCRIPT"
grep -Fq 'unset health_token' "$DEPLOY_SCRIPT"
if grep -Fq '[[ -d node_modules ]] || npm ci' "$DEPLOY_SCRIPT"; then
  echo "Production builds must not skip npm ci when node_modules already exists" >&2
  exit 1
fi
grep -Fq 'User=www-data' "$SERVICE_UNIT"
grep -Fq 'UMask=0077' "$SERVICE_UNIT"
NGINX_CONFIG="$REPO_ROOT/deploy/nginx/sell.cn12.vip.conf"
grep -Fq 'set $koshop_client_ip $remote_addr;' "$NGINX_CONFIG"
grep -Fq 'proxy_set_header X-Real-IP $koshop_client_ip;' "$NGINX_CONFIG"
grep -Fq 'if ($remote_addr = 127.0.0.1) { set $koshop_client_ip $http_cf_connecting_ip; }' "$NGINX_CONFIG"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
source_root="$tmp/source"
deploy_root="$tmp/deploy"
state_dir="$tmp/state"
app="apps/koshop-seller-console"

mkdir -p "$source_root/$app/dist/assets" "$source_root/$app/server"
printf '%s\n' '<html>new build</html>' > "$source_root/$app/dist/index.html"
printf '%s\n' 'new asset' > "$source_root/$app/dist/assets/app.js"
printf '%s\n' 'new BFF source' > "$source_root/$app/server/server.mjs"
mkdir -p "$deploy_root/$app/dist/assets" "$deploy_root/$app/server"
printf '%s\n' '<html>old stale build content from the previous deployment</html>' > "$deploy_root/$app/dist/index.html"
printf '%s\n' 'stale asset' > "$deploy_root/$app/dist/assets/stale.js"
printf '%s\n' 'old BFF source content from the previous deployment' > "$deploy_root/$app/server/server.mjs"
printf '%s\n' 'stale server file' > "$deploy_root/$app/server/stale.mjs"

sync_seller_bff_artifacts "$source_root" "$deploy_root"
grep -Fq 'new build' "$deploy_root/$app/dist/index.html"
grep -Fq 'new asset' "$deploy_root/$app/dist/assets/app.js"
test ! -e "$deploy_root/$app/dist/assets/stale.js"
grep -Fq 'new BFF source' "$deploy_root/$app/server/server.mjs"
test ! -e "$deploy_root/$app/server/stale.mjs"

runtime_systemd="$tmp/koshop-seller-bff.service"
runtime_nginx="$tmp/sell.cn12.vip.conf"
printf '%s\n' "WorkingDirectory=$deploy_root/$app/server" > "$runtime_systemd"
printf '%s\n' "root $deploy_root/$app/dist;" > "$runtime_nginx"
assert_seller_bff_runtime_paths "$deploy_root" "$runtime_systemd" "$runtime_nginx"
if assert_seller_bff_runtime_paths "$tmp/wrong-root" "$runtime_systemd" "$runtime_nginx"; then
  echo "Mismatched systemd/Nginx paths must fail preflight" >&2
  exit 1
fi

test_user=$(id -un)
test_group=$(id -gn)
prepare_seller_bff_state_dir "$state_dir" "$test_user" "$test_group"
test "$(stat -c '%a' "$state_dir")" = "700"
test "$(stat -c '%U' "$state_dir")" = "$test_user"
printf '%s\n' '{"sessions":[]}' > "$state_dir/sessions.json"
chmod 644 "$state_dir/sessions.json"
prepare_seller_bff_state_dir "$state_dir" "$test_user" "$test_group"
test "$(stat -c '%a' "$state_dir/sessions.json")" = "600"
test "$(stat -c '%U' "$state_dir/sessions.json")" = "$test_user"

ln -s "$state_dir" "$tmp/state-link"
if prepare_seller_bff_state_dir "$tmp/state-link" "$test_user" "$test_group"; then
  echo "State directory symlinks must be rejected" >&2
  exit 1
fi

echo "PASS seller BFF deployment syncs runtime artifacts and secures service-owned state."
