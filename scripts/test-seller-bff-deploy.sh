#!/usr/bin/env bash
set -euxo pipefail

REPO_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
source "$REPO_ROOT/deploy/lib/seller-bff-runtime.sh"

DEPLOY_SCRIPT="$REPO_ROOT/deploy/deploy_koshop.sh"
SERVICE_UNIT="$REPO_ROOT/deploy/systemd/koshop-seller-bff.service"
grep -Fq 'source "$REPO/deploy/lib/seller-bff-runtime.sh"' "$DEPLOY_SCRIPT"
grep -Fq 'assert_seller_bff_runtime_paths "$DEPLOY_ROOT"' "$DEPLOY_SCRIPT"
grep -Fq 'sync_seller_bff_artifacts "$REPO" "$DEPLOY_ROOT"' "$DEPLOY_SCRIPT"
grep -Fq 'prepare_seller_bff_state_dir "$SELLER_BFF_STATE_DIR"' "$DEPLOY_SCRIPT"
grep -Fq 'install -m 644 "$REPO/deploy/systemd/koshop-seller-bff.service" /etc/systemd/system/koshop-seller-bff.service' "$DEPLOY_SCRIPT"
grep -Fq 'systemctl daemon-reload' "$DEPLOY_SCRIPT"
grep -Fq 'SELLER_BFF_HEALTH_TOKEN' "$DEPLOY_SCRIPT"
grep -Fq 'KOSHOP_SELLER_OPERATOR_MAP' "$DEPLOY_SCRIPT"
grep -Fq 'health?deep=1' "$DEPLOY_SCRIPT"
grep -Fq 'resolve_seller_bff_runtime' "$DEPLOY_SCRIPT"
grep -Fq 'KOSHOP_SELLER_BFF_RUNTIME' "$DEPLOY_SCRIPT"
grep -Fq 'docker compose' "$DEPLOY_SCRIPT"
grep -Fq 'build_node_project "$REPO/apps/koshop-seller-console"' "$DEPLOY_SCRIPT"
grep -Fq 'build_node_project "$REPO/third_party/dujiao-next/user"' "$DEPLOY_SCRIPT"
grep -Fq 'node:24-alpine sh -lc' "$REPO_ROOT/deploy/lib/seller-bff-runtime.sh"
grep -Fq 'KOSHOP_SELLER_WEB_ROOT' "$DEPLOY_SCRIPT"
grep -Fq 'seller-webroot-' "$DEPLOY_SCRIPT"
grep -Fq 'verify_seller_bff_compose_health "$compose_file" seller-bff' "$DEPLOY_SCRIPT"
grep -Fq 'assert_seller_bff_compose_container "$compose_file" seller-bff "$REPO" "$SELLER_BFF_STATE_DIR"' "$DEPLOY_SCRIPT"
grep -Fq 'KOSHOP_LHC_WEB_ROOT' "$DEPLOY_SCRIPT"
grep -Fq 'sync_lhc_customizations "$REPO/third_party/live-helper-chat/lhc_web" "$LHC_WEB_ROOT"' "$DEPLOY_SCRIPT"
grep -Fq 'curl --config "$health_header_file" --fail --silent --show-error --max-time 15' "$DEPLOY_SCRIPT"
grep -Fq 'health_header_file=$(mktemp /run/koshop-health-header.XXXXXX)' "$DEPLOY_SCRIPT"
grep -Fq 'unset health_token' "$DEPLOY_SCRIPT"
if grep -Fq '[[ -d node_modules ]] || npm ci' "$DEPLOY_SCRIPT"; then
  echo "Production builds must not skip npm ci when node_modules already exists" >&2
  exit 1
fi
grep -Fq 'User=www-data' "$SERVICE_UNIT"
grep -Fq 'UMask=0077' "$SERVICE_UNIT"
NGINX_CONFIG="$REPO_ROOT/deploy/nginx/sell.mall.numbot.cn.conf"
grep -Fq 'set $koshop_client_ip $remote_addr;' "$NGINX_CONFIG"
grep -Fq 'proxy_set_header X-Real-IP $koshop_client_ip;' "$NGINX_CONFIG"
grep -Fq 'if ($remote_addr = 127.0.0.1) { set $koshop_client_ip $http_cf_connecting_ip; }' "$NGINX_CONFIG"
# Exercise the actual checked-in indented Nginx config, not a simplified line.
assert_seller_bff_runtime_paths /var/www/koshop "$SERVICE_UNIT" "$NGINX_CONFIG"
preflight_line=$(grep -nF 'assert_seller_bff_runtime_paths "$DEPLOY_ROOT"' "$DEPLOY_SCRIPT" | cut -d: -f1)
lhc_sync_line=$(grep -nF 'sync_lhc_customizations "$REPO/third_party/live-helper-chat/lhc_web"' "$DEPLOY_SCRIPT" | cut -d: -f1)
buyer_probe_line=$(grep -nF 'verify_buyer_chat_header_runtime' "$DEPLOY_SCRIPT" | cut -d: -f1)
buyer_activate_line=$(grep -nF 'sync_public_web_artifacts "$REPO/third_party/dujiao-next/user/dist" "$BUYER_WEB_ROOT"' "$DEPLOY_SCRIPT" | cut -d: -f1)
[[ "$preflight_line" -lt "$lhc_sync_line" && "$lhc_sync_line" -lt "$buyer_probe_line" && "$buyer_probe_line" -lt "$buyer_activate_line" ]]

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# Deployment must fail closed on any staged, unstaged, or untracked source.
# These are isolated temporary repositories; production worktrees are untouched.
clean_fixture="$tmp/clean-source"
mkdir -p "$clean_fixture"
git -C "$clean_fixture" init -q
git -C "$clean_fixture" config user.email fixture@example.invalid
git -C "$clean_fixture" config user.name "Koshop Fixture"
printf '%s\n' 'committed source' > "$clean_fixture/tracked.txt"
git -C "$clean_fixture" add tracked.txt
git -C "$clean_fixture" commit -qm 'fixture baseline'
assert_clean_deploy_source "$clean_fixture"

if output=$(assert_clean_deploy_source "$tmp/not-a-repository" 2>&1); then
  echo "Non-Git deployment sources must be rejected" >&2
  exit 1
fi
grep -Fq "not a Git work tree" <<<"$output"

printf '%s\n' 'unstaged edit' >> "$clean_fixture/tracked.txt"
if output=$(assert_clean_deploy_source "$clean_fixture" 2>&1); then
  echo "Unstaged source changes must block deployment" >&2
  exit 1
fi
grep -Fq 'tracked.txt' <<<"$output"
git -C "$clean_fixture" checkout -- tracked.txt

printf '%s\n' 'staged edit' >> "$clean_fixture/tracked.txt"
git -C "$clean_fixture" add tracked.txt
if output=$(assert_clean_deploy_source "$clean_fixture" 2>&1); then
  echo "Staged source changes must block deployment" >&2
  exit 1
fi
grep -Fq 'tracked.txt' <<<"$output"

git -C "$clean_fixture" reset --hard -q HEAD
printf '%s\n' 'untracked source' > "$clean_fixture/untracked.txt"
if output=$(assert_clean_deploy_source "$clean_fixture" 2>&1); then
  echo "Untracked source files must block deployment" >&2
  exit 1
fi
grep -Fq 'untracked.txt' <<<"$output"

# The production entrypoint must execute the guard before calculating the
# deployment diff or reaching any build/sync/restart action.
guard_line=$(grep -nF 'assert_clean_deploy_source "$REPO"' "$DEPLOY_SCRIPT" | cut -d: -f1)
diff_line=$(grep -nF 'changed=$(git -C "$REPO" diff' "$DEPLOY_SCRIPT" | cut -d: -f1)
first_effect_line=$(grep -nE 'build_node_project|sync_lhc_customizations|sync_public_web_artifacts|systemctl restart|docker compose.* (up|restart)' "$DEPLOY_SCRIPT" | head -1 | cut -d: -f1)
[[ -n "$guard_line" && "$guard_line" -lt "$diff_line" && "$guard_line" -lt "$first_effect_line" ]]
echo "PASS deployment refuses staged, unstaged and untracked source before side effects."

mkdir -p "$tmp/bin" "$tmp/compose"
touch "$tmp/compose/compose.yml"
cat > "$tmp/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
printf '%s\n' seller-bff api lhc-php
DOCKER
chmod +x "$tmp/bin/docker"
[[ "$(PATH="$tmp/bin:$PATH" resolve_seller_bff_runtime auto "$tmp/compose/compose.yml")" == compose ]]
[[ "$(resolve_seller_bff_runtime systemd "$tmp/compose/compose.yml")" == systemd ]]
if PATH="$tmp/bin:$PATH" resolve_seller_bff_runtime compose "$tmp/compose/missing.yml"; then
  echo "Forced Compose mode must fail when its file is missing" >&2
  exit 1
fi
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


# Static storefront copies preserve .user.ini and previously published assets.
web_source="$tmp/web-source"
web_root="$tmp/web-root"
mkdir -p "$web_source/assets" "$web_root/assets"
printf '%s\n' '<html>new storefront</html>' > "$web_source/index.html"
printf '%s\n' 'new storefront asset' > "$web_source/assets/new.js"
printf '%s\n' 'old storefront asset' > "$web_root/assets/old.js"
printf '%s\n' 'host-managed config' > "$web_root/.user.ini"
sync_public_web_artifacts "$web_source" "$web_root"
grep -Fq 'new storefront' "$web_root/index.html"
grep -Fq 'new storefront asset' "$web_root/assets/new.js"
grep -Fq 'host-managed config' "$web_root/.user.ini"
test -f "$web_root/assets/old.js"

# LHC source sync must preserve live settings, uploads and runtime data.
lhc_source="$tmp/lhc-source"
lhc_live="$tmp/lhc-live"
mkdir -p "$lhc_source/modules/lhkoshopchat" "$lhc_source/settings" "$lhc_source/var/uploads" "$lhc_source/cache/compiledtemplates"
mkdir -p "$lhc_live/modules/lhkoshopchat" "$lhc_live/settings" "$lhc_live/var/uploads" "$lhc_live/cache/compiledtemplates" "$lhc_live/cache/cacheconfig"
printf '%s\n' 'new controller' > "$lhc_source/modules/lhkoshopchat/public.php"
printf '%s\n' 'source settings' > "$lhc_source/settings/settings.ini.php"
printf '%s\n' 'source upload' > "$lhc_source/var/uploads/source-only.txt"
printf '%s\n' 'source cache' > "$lhc_source/cache/compiledtemplates/source-only.php"
printf '%s\n' 'production settings' > "$lhc_live/settings/settings.ini.php"
printf '%s\n' 'production upload' > "$lhc_live/var/uploads/keep.txt"
printf '%s\n' 'old compiled cache' > "$lhc_live/cache/compiledtemplates/old.php"
sync_lhc_customizations "$lhc_source" "$lhc_live" "$(id -un)" "$(id -gn)"
grep -Fq 'new controller' "$lhc_live/modules/lhkoshopchat/public.php"
grep -Fq 'production settings' "$lhc_live/settings/settings.ini.php"
grep -Fq 'production upload' "$lhc_live/var/uploads/keep.txt"
test ! -e "$lhc_live/var/uploads/source-only.txt"
test ! -e "$lhc_live/cache/compiledtemplates/old.php"
test ! -e "$lhc_live/cache/compiledtemplates/source-only.php"

# Compose deployment must match the actual Nginx root/proxy and container mounts.
compose_nginx="$tmp/sell.mall.numbot.cn.conf"
cat > "$compose_nginx" <<'NGINX'
server {
    server_name sell.mall.numbot.cn;
    root /tmp/koshop-seller-web;
    location ^~ /api/koshop-seller/ {
        proxy_pass http://127.0.0.1:18100;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
NGINX
assert_seller_bff_compose_nginx /tmp/koshop-seller-web "$compose_nginx"
mkdir -p "$tmp/compose-repo/apps/koshop-seller-console/server" "$tmp/compose-state"
(
  docker() {
    if [[ "$1" == compose && "$6" == ps ]]; then
      printf '%s\n' fixture-container
      return 0
    fi
    if [[ "$1" == inspect ]]; then
      printf 'node:24-alpine|/app|node server.mjs|host|%s=>/app:false;%s=>/state:true;\n' \
        "$tmp/compose-repo/apps/koshop-seller-console/server" "$tmp/compose-state"
      return 0
    fi
    return 99
  }
  assert_seller_bff_compose_container "$tmp/compose.yml" seller-bff "$tmp/compose-repo" "$tmp/compose-state"
)

runtime_systemd="$tmp/koshop-seller-bff.service"
runtime_nginx="$tmp/sell.mall.numbot.cn.conf"
printf '%s\n' "WorkingDirectory=$deploy_root/$app/server" > "$runtime_systemd"
sed "s|/var/www/koshop|$deploy_root|g" "$NGINX_CONFIG" > "$runtime_nginx"
assert_seller_bff_runtime_paths "$deploy_root" "$runtime_systemd" "$runtime_nginx"
if assert_seller_bff_runtime_paths "$tmp/wrong-root" "$runtime_systemd" "$runtime_nginx"; then
  echo "Mismatched systemd/Nginx paths must fail preflight" >&2
  exit 1
fi

sed 's|proxy_pass http://127.0.0.1:18100;|proxy_pass http://127.0.0.1:18100/;|' "$runtime_nginx" > "$tmp/trailing-slash.conf"
if assert_seller_bff_runtime_paths "$deploy_root" "$runtime_systemd" "$tmp/trailing-slash.conf"; then
  echo "Trailing proxy URI rewrites the API path and must fail" >&2
  exit 1
fi
sed 's|proxy_set_header X-Forwarded-Proto https;|proxy_set_header X-Forwarded-Proto http;|' "$runtime_nginx" > "$tmp/wrong-scheme.conf"
if assert_seller_bff_runtime_paths "$deploy_root" "$runtime_systemd" "$tmp/wrong-scheme.conf"; then
  echo "Wrong public scheme must fail" >&2
  exit 1
fi

# Local fixtures only: replace curl within a subshell, never contact the
# real storefront or LHC service as part of this deployment regression.
(
  fixture_headers='Content-Type, Authorization, X-Koshop-Chat-Session, X-Koshop-Expected-Buyer-Id'
  fixture_origin='https://buyer.fixture.invalid'
  fixture_status=204
  fixture_methods='GET, POST, OPTIONS'
  curl() {
    local output=''
    while (($#)); do
      if [[ "$1" == --dump-header ]]; then output="$2"; shift 2; else shift; fi
    done
    [[ -n "$output" ]] || return 99
    printf 'HTTP/2 %s\r\nAccess-Control-Allow-Origin: %s\r\nAccess-Control-Allow-Headers: %s\r\nAccess-Control-Allow-Methods: %s\r\n\r\n' \
      "$fixture_status" "$fixture_origin" "$fixture_headers" "$fixture_methods" > "$output"
    printf '%s' "$fixture_status"
  }
  verify_buyer_chat_header_runtime 'https://chat.fixture.invalid/public' 'https://buyer.fixture.invalid'
  # A v2 frontend cannot be switched onto a proxy lacking the protocol header.
  if verify_buyer_chat_header_runtime 'https://chat.fixture.invalid/public' 'https://buyer.fixture.invalid' 2; then exit 1; fi
  fixture_headers='Content-Type, Authorization, X-Koshop-Chat-Session, X-Koshop-Expected-Buyer-Id, X-Koshop-Chat-Pending-Protocol'
  verify_buyer_chat_header_runtime 'https://chat.fixture.invalid/public' 'https://buyer.fixture.invalid' 2
  fixture_headers='Content-Type, Authorization, X-Koshop-Chat-Session'
  if verify_buyer_chat_header_runtime 'https://chat.fixture.invalid/public' 'https://buyer.fixture.invalid'; then exit 1; fi
  fixture_headers='Content-Type, Authorization, X-Koshop-Chat-Session, X-Koshop-Expected-Buyer-Id'
  fixture_origin='https://other.fixture.invalid'
  if verify_buyer_chat_header_runtime 'https://chat.fixture.invalid/public' 'https://buyer.fixture.invalid'; then exit 1; fi
  fixture_origin='https://buyer.fixture.invalid'
  fixture_status=200
  if verify_buyer_chat_header_runtime 'https://chat.fixture.invalid/public' 'https://buyer.fixture.invalid'; then exit 1; fi
  fixture_status=204
  fixture_methods='GET, OPTIONS'
  if verify_buyer_chat_header_runtime 'https://chat.fixture.invalid/public' 'https://buyer.fixture.invalid'; then exit 1; fi
)
echo "PASS deployed API prefix, scheme, and buyer runtime compatibility preflight."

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
