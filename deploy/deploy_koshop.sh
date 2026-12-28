#!/usr/bin/env bash
set -euo pipefail

REPO=\${REPO:-/opt/koshop}
DEPLOY_ROOT=\${DEPLOY_ROOT:-/var/www/koshop}
BFF_USER=\${BFF_USER:-www-data}
BFF_GROUP=\${BFF_GROUP:-www-data}
BASE_REF=\${BASE_REF:-HEAD~1}
TARGET_REF=\${TARGET_REF:-HEAD}
COMPOSE_FILE=\${COMPOSE_FILE:-$REPO/runtime/compose.yml}
SELLER_BFF_RUNTIME=\${SELLER_BFF_RUNTIME:-auto}
SELLER_BFF_SERVICE=\${SELLER_BFF_SERVICE:-seller-bff}
SELLER_BFF_STATE_DIR=\${SELLER_BFF_STATE_DIR:-/var/lib/koshop-seller-bff}
SELLER_WEB_ROOT=\${SELLER_WEB_ROOT:-/www/wwwroot/sell.mall.numbot.cn}
SELLER_NGINX_CONFIG=\${SELLER_NGINX_CONFIG:-/www/server/panel/vhost/nginx/sell.mall.numbot.cn.conf}
BUYER_WEB_ROOT=\${BUYER_WEB_ROOT:-/www/wwwroot/mall.numbot.cn}
LHC_WEB_ROOT=\${LHC_WEB_ROOT:-/www/wwwroot/kefu.mall.numbot.cn/lhc_web}
LHC_OWNER=\${LHC_OWNER:-www}
LHC_GROUP=\${LHC_GROUP:-www}
LHC_PHP_SERVICE=\${LHC_PHP_SERVICE:-lhc-php}
KOSHOP_LHC_HEALTH_URL=\${KOSHOP_LHC_HEALTH_URL:-https://kefu.mall.numbot.cn/}

source "$REPO/deploy/lib/seller-bff-runtime.sh"

changed=$(git -C "$REPO" diff --name-only "$BASE_REF" "$TARGET_REF")

seller_deploy_changed=false
if grep -Eq '^(apps/koshop-seller-console/|deploy/deploy_koshop\.sh$|deploy/lib/seller-bff-runtime\.sh$|deploy/systemd/koshop-seller-bff\.service$|deploy/nginx/)' <<<"$changed"; then
  seller_deploy_changed=true
fi

buyer_deploy_changed=false
if grep -q '^third_party/dujiao-next/user/' <<<"$changed"; then
  buyer_deploy_changed=true
fi

lhc_deploy_changed=false
if grep -q '^third_party/live-helper-chat/' <<<"$changed"; then
  lhc_deploy_changed=true
fi

seller_compose_mode=false
if [[ "$seller_deploy_changed" == true ]]; then
  case "$SELLER_BFF_RUNTIME" in
    compose)
      assert_seller_bff_compose_service "$COMPOSE_FILE" "$SELLER_BFF_SERVICE"
      seller_compose_mode=true
      ;;
    systemd)
      assert_seller_bff_runtime_paths "$DEPLOY_ROOT" "$REPO/deploy/systemd/koshop-seller-bff.service" "$REPO/deploy/nginx/sell.cn12.vip.conf"
      ;;
    auto)
      if [[ -f "$COMPOSE_FILE" ]]; then
        assert_seller_bff_compose_service "$COMPOSE_FILE" "$SELLER_BFF_SERVICE"
        seller_compose_mode=true
        assert_seller_bff_compose_nginx "$SELLER_WEB_ROOT" "$SELLER_NGINX_CONFIG"
      else
        assert_seller_bff_runtime_paths "$DEPLOY_ROOT" "$REPO/deploy/systemd/koshop-seller-bff.service" "$REPO/deploy/nginx/sell.cn12.vip.conf"
      fi
      ;;
    *)
      echo '[koshop] SELLER_BFF_RUNTIME must be auto, compose or systemd' >&2
      exit 2
      ;;
  esac
fi

if [[ "$buyer_deploy_changed" == true ]]; then
  echo '[koshop] building Dujiao-Next buyer frontend'
  build_node_project "$REPO/third_party/dujiao-next/user"
fi

if [[ "$lhc_deploy_changed" == true ]]; then
  echo '[koshop] syncing Live Helper Chat source without deleting runtime data'
  sync_lhc_customizations "$REPO/third_party/live-helper-chat/lhc_web" "$LHC_WEB_ROOT" "$LHC_OWNER" "$LHC_GROUP"
  if [[ -f "$COMPOSE_FILE" ]] && command -v docker >/dev/null 2>&1 &&
    docker compose -f "$COMPOSE_FILE" config --services | grep -Fxq "$LHC_PHP_SERVICE"; then
    echo '[koshop] restarting Compose-managed LHC PHP-FPM'
    restart_lhc_php_compose "$COMPOSE_FILE" "$LHC_PHP_SERVICE"
  elif [[ -n "\${LHC_PHP_RESTART_COMMAND:-}" ]]; then
    bash -lc "$LHC_PHP_RESTART_COMMAND"
  else
    echo '[koshop] ERROR: LHC changed but no Compose lhc-php service or LHC_PHP_RESTART_COMMAND is configured' >&2
    exit 1
  fi
  curl --fail --silent --show-error --max-time 15 --output /dev/null "$KOSHOP_LHC_HEALTH_URL"
  if [[ -f "$COMPOSE_FILE" ]] && docker compose -f "$COMPOSE_FILE" config --services | grep -Fxq "$SELLER_BFF_SERVICE"; then
    verify_seller_bff_compose_health "$COMPOSE_FILE" "$SELLER_BFF_SERVICE"
  fi
fi

if [[ "$buyer_deploy_changed" == true ]]; then
  # Do not expose the new buyer frontend until the live PHP route confirms
  # the current origin and every session / identity header.
  if grep -Fq 'X-Koshop-Chat-Session' "$REPO/third_party/dujiao-next/user/src/components/CustomerChatOverlay.vue"; then
    buyer_pending_protocol=0
    if grep -Fq 'X-Koshop-Chat-Pending-Protocol' "$REPO/third_party/dujiao-next/user/src/components/CustomerChatOverlay.vue"; then
      buyer_pending_protocol=2
    fi
    verify_buyer_chat_header_runtime \
      "\${KOSHOP_PUBLIC_CHAT_PREFLIGHT_URL:-https://kefu.mall.numbot.cn/index.php/site_admin/koshopchat/public/(action)/start}" \
      "\${KOSHOP_PUBLIC_CHAT_PREFLIGHT_ORIGIN:-https://mall.numbot.cn}" \
      "$buyer_pending_protocol"
  fi
  echo '[koshop] syncing buyer storefront to configured web root'
  sync_public_web_artifacts "$REPO/third_party/dujiao-next/user/dist" "$BUYER_WEB_ROOT"
fi

if [[ "$seller_deploy_changed" == true ]]; then
  echo '[koshop] building seller console'
  build_node_project "$REPO/apps/koshop-seller-console"

  if [[ "$seller_compose_mode" == true ]]; then
    echo '[koshop] deploying seller static assets and restarting Compose-managed Node 24 BFF'
    assert_seller_bff_compose_nginx "$SELLER_WEB_ROOT" "$SELLER_NGINX_CONFIG"
    sync_public_web_artifacts "$REPO/apps/koshop-seller-console/dist" "$SELLER_WEB_ROOT"
    docker compose -f "$COMPOSE_FILE" up -d --no-deps "$SELLER_BFF_SERVICE"
    docker compose -f "$COMPOSE_FILE" restart "$SELLER_BFF_SERVICE"
    assert_seller_bff_compose_container "$COMPOSE_FILE" "$SELLER_BFF_SERVICE" "$REPO" "$SELLER_BFF_STATE_DIR"
    verify_seller_bff_compose_health "$COMPOSE_FILE" "$SELLER_BFF_SERVICE"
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
      if command -v node >/dev/null 2>&1; then
        health_token_value=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
      else
        health_token_value=$(docker run --rm node:24-alpine node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
      fi
      ensure_env SELLER_BFF_HEALTH_TOKEN "$health_token_value"
      unset health_token_value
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
    echo '[koshop] restarting systemd-managed seller BFF'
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
fi
