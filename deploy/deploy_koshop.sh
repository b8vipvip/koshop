#!/usr/bin/env bash
set -euo pipefail

REPO=${REPO:-/opt/koshop}
DEPLOY_ROOT=${KOSHOP_DEPLOY_ROOT:-/var/www/koshop}
SELLER_WEB_ROOT=${KOSHOP_SELLER_WEB_ROOT:-}
SELLER_NGINX_CONFIG=${KOSHOP_SELLER_NGINX_CONFIG:-/www/server/panel/vhost/nginx/sell.mall.numbot.cn.conf}
SELLER_BFF_STATE_DIR=${KOSHOP_SELLER_BFF_STATE_DIR:-/var/lib/koshop-seller-bff}
COMPOSE_FILE=${KOSHOP_COMPOSE_FILE:-$REPO/runtime/compose.yml}
BUYER_WEB_ROOT=${KOSHOP_BUYER_WEB_ROOT:-/www/wwwroot/mall.numbot.cn}
LHC_WEB_ROOT=${KOSHOP_LHC_WEB_ROOT:-/www/wwwroot/kefu.mall.numbot.cn/lhc_web}
LHC_OWNER=${KOSHOP_LHC_OWNER:-www}
LHC_GROUP=${KOSHOP_LHC_GROUP:-www}
LHC_PHP_SERVICE=${KOSHOP_LHC_PHP_SERVICE:-lhc-php}
LHC_HEALTH_URL=${KOSHOP_LHC_HEALTH_URL:-https://kefu.mall.numbot.cn/index.php/site_admin/user/login}
BFF_USER=${BFF_USER:-www-data}
BFF_GROUP=${BFF_GROUP:-www-data}
BASE_REF=${BASE_REF:-HEAD~1}
TARGET_REF=${TARGET_REF:-HEAD}

source "$REPO/deploy/lib/seller-bff-runtime.sh"

assert_clean_deploy_source "$REPO"

changed=$(git -C "$REPO" diff --name-only "$BASE_REF" "$TARGET_REF")

seller_deploy_changed=false
if grep -Eq '^(apps/koshop-seller-console/|deploy/deploy_koshop\.sh$|deploy/lib/seller-bff-runtime\.sh$|deploy/systemd/koshop-seller-bff\.service$|deploy/nginx/sell\.mall\.numbot\.cn\.conf$)' <<<"$changed"; then
  seller_deploy_changed=true
fi

compose_file="$COMPOSE_FILE"
seller_bff_runtime=systemd
if [[ "$seller_deploy_changed" == true ]]; then
  seller_bff_runtime=$(resolve_seller_bff_runtime "${KOSHOP_SELLER_BFF_RUNTIME:-auto}" "$compose_file")
  if [[ "$seller_bff_runtime" == compose ]]; then
    [[ -n "$SELLER_WEB_ROOT" ]] || SELLER_WEB_ROOT=/www/wwwroot/sell.mall.numbot.cn
    assert_seller_bff_compose_nginx "$SELLER_WEB_ROOT" "$SELLER_NGINX_CONFIG"
  else
    [[ -n "$SELLER_WEB_ROOT" ]] || SELLER_WEB_ROOT="$DEPLOY_ROOT/apps/koshop-seller-console/dist"
    echo '[koshop] validating legacy systemd seller BFF runtime paths'
    assert_seller_bff_runtime_paths "$DEPLOY_ROOT" "$REPO/deploy/systemd/koshop-seller-bff.service" "$REPO/deploy/nginx/sell.mall.numbot.cn.conf"
  fi
fi

buyer_deploy_changed=false
if grep -q '^third_party/dujiao-next/user/' <<<"$changed"; then
  buyer_deploy_changed=true
  echo '[koshop] building Dujiao-Next buyer frontend'
  build_node_project "$REPO/third_party/dujiao-next/user"
fi

if grep -q '^third_party/live-helper-chat/' <<<"$changed"; then
  echo '[koshop] syncing Live Helper Chat source without deleting runtime data'
  sync_lhc_customizations "$REPO/third_party/live-helper-chat/lhc_web" "$LHC_WEB_ROOT" "$LHC_OWNER" "$LHC_GROUP"
  if [[ -f "$COMPOSE_FILE" ]] && docker compose --project-directory "$(dirname "$COMPOSE_FILE")" -f "$COMPOSE_FILE" config --services | grep -Fxq "$LHC_PHP_SERVICE"; then
    echo '[koshop] restarting Compose-managed LHC PHP-FPM'
    restart_compose_service "$COMPOSE_FILE" "$LHC_PHP_SERVICE"
  elif [[ -n "${KOSHOP_LHC_PHP_RESTART_COMMAND:-}" ]]; then
    bash -lc "$KOSHOP_LHC_PHP_RESTART_COMMAND"
  else
    echo '[koshop] ERROR: LHC source changed but no Compose lhc-php service or KOSHOP_LHC_PHP_RESTART_COMMAND is configured' >&2
    exit 1
  fi
  wait_for_http_url "$LHC_HEALTH_URL"
  if [[ -f "$COMPOSE_FILE" ]] && docker compose --project-directory "$(dirname "$COMPOSE_FILE")" -f "$COMPOSE_FILE" config --services | grep -Fxq 'seller-bff'; then
    verify_seller_bff_compose_health "$COMPOSE_FILE" seller-bff
  fi
fi

if [[ "$buyer_deploy_changed" == true ]]; then
  # Build is prepared before touching LHC; expose the new frontend only
  # after the compatible PHP source sync and running API preflight succeed.
  if grep -Fq 'X-Koshop-Chat-Session' "$REPO/third_party/dujiao-next/user/src/components/CustomerChatOverlay.vue"; then
    buyer_pending_protocol=0
    if grep -Fq 'X-Koshop-Chat-Pending-Protocol' "$REPO/third_party/dujiao-next/user/src/components/CustomerChatOverlay.vue"; then
      buyer_pending_protocol=2
    fi
    verify_buyer_chat_header_runtime "${KOSHOP_PUBLIC_CHAT_PREFLIGHT_URL:-https://kefu.mall.numbot.cn/index.php/site_admin/koshopchat/public/(action)/start}" "${KOSHOP_PUBLIC_CHAT_PREFLIGHT_ORIGIN:-https://mall.numbot.cn}" "$buyer_pending_protocol"
  fi
  sync_public_web_artifacts "$REPO/third_party/dujiao-next/user/dist" "$BUYER_WEB_ROOT"
fi

if [[ "$seller_deploy_changed" == true ]]; then
  echo "[koshop] seller BFF runtime: $seller_bff_runtime"
  echo '[koshop] building seller console'
  build_node_project "$REPO/apps/koshop-seller-console"

  if [[ "$seller_bff_runtime" == compose ]]; then
    compose_project_dir=$(dirname "$compose_file")
    compose=(docker compose --project-directory "$compose_project_dir" -f "$compose_file")
    prepare_seller_bff_state_dir "$SELLER_BFF_STATE_DIR" 1002 1003
    "${compose[@]}" up -d --no-deps seller-bff
    "${compose[@]}" restart seller-bff
    assert_seller_bff_compose_container "$compose_file" seller-bff "$REPO" "$SELLER_BFF_STATE_DIR"
    verify_seller_bff_compose_health "$compose_file" seller-bff
  else
    if [[ "$(realpath -m "$REPO")" != "$(realpath -m "$DEPLOY_ROOT")" ]]; then
      sync_seller_bff_artifacts "$REPO" "$DEPLOY_ROOT"
    fi
    install -m 644 "$REPO/deploy/systemd/koshop-seller-bff.service" /etc/systemd/system/koshop-seller-bff.service
    systemctl daemon-reload
    install -d -m 750 /etc/koshop
    touch /etc/koshop/seller-bff.env
    chmod 640 /etc/koshop/seller-bff.env
    ensure_env() {
      local key="$1"
      local value="$2"
      grep -q "^$key=" /etc/koshop/seller-bff.env || printf '%s=%s\n' "$key" "$value" >> /etc/koshop/seller-bff.env
    }
    ensure_env DUJIAO_API_BASE http://127.0.0.1:8080
    ensure_env LHC_API_BASE http://127.0.0.1
    ensure_env LHC_API_TOKEN ''
    ensure_env KOSHOP_SELLER_OPERATOR_MAP '{}'
    if ! grep -Eq '^SELLER_BFF_HEALTH_TOKEN=.+$' /etc/koshop/seller-bff.env; then
      sed -i '/^SELLER_BFF_HEALTH_TOKEN=/d' /etc/koshop/seller-bff.env
      health_token_value=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
      ensure_env SELLER_BFF_HEALTH_TOKEN "$health_token_value"
    fi
    for key in DUJIAO_ADMIN_TOKEN SELLER_SESSION_FILE SELLER_SESSION_TTL_SECONDS DUJIAO_DASHBOARD_PATH DUJIAO_PRODUCTS_PATH DUJIAO_PRODUCT_DETAIL_PATH DUJIAO_ORDERS_PATH DUJIAO_ORDER_DETAIL_PATH DUJIAO_FINANCE_PATH DUJIAO_SETTINGS_PATH; do
      ensure_env "$key" ''
    done
    lhc_token=$(sed -n 's/^LHC_API_TOKEN=//p' /etc/koshop/seller-bff.env | tail -n 1)
    if [[ -z "$lhc_token" ]]; then
      echo '[koshop] ERROR: set LHC_API_TOKEN in /etc/koshop/seller-bff.env and configure the same value as KOSHOP_CHAT_API_TOKEN in the active PHP runtime before deployment.' >&2
      exit 1
    fi
    prepare_seller_bff_state_dir "$SELLER_BFF_STATE_DIR" "$BFF_USER" "$BFF_GROUP"
    echo '[koshop] restarting seller BFF'
    systemctl restart koshop-seller-bff
    health_token=$(sed -n 's/^SELLER_BFF_HEALTH_TOKEN=//p' /etc/koshop/seller-bff.env | tail -n 1)
    if [[ -z "$health_token" ]]; then echo '[koshop] ERROR: SELLER_BFF_HEALTH_TOKEN is empty' >&2; exit 1; fi
    health_header_file=$(mktemp /run/koshop-health-header.XXXXXX)
    chmod 600 "$health_header_file"
    printf 'header = "X-Koshop-Health-Token: %s"\n' "$health_token" > "$health_header_file"
    unset health_token
    if ! health_response=$(curl --config "$health_header_file" --fail --silent --show-error --max-time 15 'http://127.0.0.1:18100/api/koshop-seller/health?deep=1'); then
      rm -f "$health_header_file"
      echo '[koshop] ERROR: authenticated deep health check failed' >&2
      exit 1
    fi
    rm -f "$health_header_file"
    printf '%s' "$health_response" | node -e 'let raw="";process.stdin.on("data",c=>raw+=c);process.stdin.on("end",()=>{const h=JSON.parse(raw);if(h.ok!==true||h.stateWritable!==true||h.integrations?.dujiao?.reachable!==true||h.integrations?.lhc?.authenticated!==true)process.exit(1)})'
  fi

  # Deploy the seller SPA only after the BFF runtime has passed its deep
  # health check. Preserve host-managed .user.ini while replacing stale assets.
  if [[ -d "$SELLER_WEB_ROOT" ]]; then
    install -d -m 700 /var/backups/koshop
    seller_web_backup="/var/backups/koshop/seller-webroot-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
    tar --numeric-owner -czpf "$seller_web_backup" -C "$SELLER_WEB_ROOT" --exclude='./.user.ini' .
  else
    install -d -m 755 "$SELLER_WEB_ROOT"
  fi
  sync_public_web_artifacts "$REPO/apps/koshop-seller-console/dist" "$SELLER_WEB_ROOT"
fi
