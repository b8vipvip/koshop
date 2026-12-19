#!/usr/bin/env bash
set -euo pipefail

REPO=${REPO:-/opt/koshop}
DEPLOY_ROOT=/var/www/koshop
BFF_USER=${BFF_USER:-www-data}
BFF_GROUP=${BFF_GROUP:-www-data}
source "$REPO/deploy/lib/seller-bff-runtime.sh"
BASE_REF=${BASE_REF:-HEAD~1}
TARGET_REF=${TARGET_REF:-HEAD}
changed=$(git -C "$REPO" diff --name-only "$BASE_REF" "$TARGET_REF")

if grep -q '^third_party/dujiao-next/user/' <<<"$changed"; then
  echo '[koshop] building Dujiao-Next buyer frontend'
  cd "$REPO/third_party/dujiao-next/user"
  npm ci
  npm run build
  rsync -a --delete dist/ /var/www/dujiao-next-user/
fi

if grep -q '^third_party/live-helper-chat/' <<<"$changed"; then
  echo '[koshop] syncing Live Helper Chat customizations'
  rsync -a --delete --exclude='/settings/settings.ini.php' "$REPO/third_party/live-helper-chat/lhc_web/" /var/www/live-helper-chat/lhc_web/
  rm -rf /var/www/live-helper-chat/lhc_web/cache/cacheconfig/* /var/www/live-helper-chat/lhc_web/cache/compiledtemplates/*
fi

if grep -Eq '^(apps/koshop-seller-console/|deploy/deploy_koshop.sh|deploy/lib/seller-bff-runtime.sh|deploy/systemd/koshop-seller-bff.service|deploy/nginx/sell.cn12.vip.conf)
  assert_seller_bff_runtime_paths "$DEPLOY_ROOT" "$REPO/deploy/systemd/koshop-seller-bff.service" "$REPO/deploy/nginx/sell.cn12.vip.conf"
  echo '[koshop] building seller console and preserving seller BFF configuration'
  cd "$REPO/apps/koshop-seller-console"; npm ci; npm run build
  if [[ "$(realpath -m "$REPO")" != "$(realpath -m "$DEPLOY_ROOT")" ]]; then
    sync_seller_bff_artifacts "$REPO" "$DEPLOY_ROOT"
  fi
  install -m 644 "$REPO/deploy/systemd/koshop-seller-bff.service" /etc/systemd/system/koshop-seller-bff.service; systemctl daemon-reload
  install -d -m 750 /etc/koshop; touch /etc/koshop/seller-bff.env; chmod 640 /etc/koshop/seller-bff.env
  ensure_env(){ grep -q "^$1=" /etc/koshop/seller-bff.env || printf '%s=%s\n' "$1" "$2" >> /etc/koshop/seller-bff.env; }
  ensure_env DUJIAO_API_BASE http://127.0.0.1:8080
  ensure_env LHC_API_BASE http://127.0.0.1
  ensure_env LHC_API_TOKEN ''
  for key in DUJIAO_ADMIN_TOKEN SELLER_SESSION_FILE SELLER_SESSION_TTL_SECONDS DUJIAO_DASHBOARD_PATH DUJIAO_PRODUCTS_PATH DUJIAO_PRODUCT_DETAIL_PATH DUJIAO_ORDERS_PATH DUJIAO_ORDER_DETAIL_PATH DUJIAO_FINANCE_PATH DUJIAO_SETTINGS_PATH; do ensure_env "$key" ''; done
  lhc_token=$(sed -n 's/^LHC_API_TOKEN=//p' /etc/koshop/seller-bff.env | tail -n 1)
  if [[ -z "$lhc_token" ]]; then
    echo '[koshop] ERROR: set LHC_API_TOKEN in /etc/koshop/seller-bff.env and configure the same value as KOSHOP_CHAT_API_TOKEN in the active PHP runtime before deployment.' >&2
    exit 1
  fi
  prepare_seller_bff_state_dir /var/lib/koshop-seller-bff "$BFF_USER" "$BFF_GROUP"
  echo '[koshop] Dujiao Admin token is optional; sign in through the seller console'; systemctl restart koshop-seller-bff
  for path in health auth/me; do curl -sS "http://127.0.0.1:18100/api/koshop-seller/$path" | head -c 500; echo; done
fi
 <<<"$changed"; then
  assert_seller_bff_runtime_paths "$DEPLOY_ROOT" "$REPO/deploy/systemd/koshop-seller-bff.service" "$REPO/deploy/nginx/sell.cn12.vip.conf"
  echo '[koshop] building seller console and preserving seller BFF configuration'
  cd "$REPO/apps/koshop-seller-console"; npm ci; npm run build
  if [[ "$(realpath -m "$REPO")" != "$(realpath -m "$DEPLOY_ROOT")" ]]; then
    sync_seller_bff_artifacts "$REPO" "$DEPLOY_ROOT"
  fi
  install -d -m 750 /etc/koshop; touch /etc/koshop/seller-bff.env; chmod 640 /etc/koshop/seller-bff.env
  ensure_env(){ grep -q "^$1=" /etc/koshop/seller-bff.env || printf '%s=%s\n' "$1" "$2" >> /etc/koshop/seller-bff.env; }
  ensure_env DUJIAO_API_BASE http://127.0.0.1:8080
  ensure_env LHC_API_BASE http://127.0.0.1
  ensure_env LHC_API_TOKEN ''
  for key in DUJIAO_ADMIN_TOKEN SELLER_SESSION_FILE SELLER_SESSION_TTL_SECONDS DUJIAO_DASHBOARD_PATH DUJIAO_PRODUCTS_PATH DUJIAO_PRODUCT_DETAIL_PATH DUJIAO_ORDERS_PATH DUJIAO_ORDER_DETAIL_PATH DUJIAO_FINANCE_PATH DUJIAO_SETTINGS_PATH; do ensure_env "$key" ''; done
  lhc_token=$(sed -n 's/^LHC_API_TOKEN=//p' /etc/koshop/seller-bff.env | tail -n 1)
  if [[ -z "$lhc_token" ]]; then
    echo '[koshop] ERROR: set LHC_API_TOKEN in /etc/koshop/seller-bff.env and configure the same value as KOSHOP_CHAT_API_TOKEN in the active PHP runtime before deployment.' >&2
    exit 1
  fi
  prepare_seller_bff_state_dir /var/lib/koshop-seller-bff "$BFF_USER" "$BFF_GROUP"
  echo '[koshop] Dujiao Admin token is optional; sign in through the seller console'; systemctl restart koshop-seller-bff
  for path in health auth/me; do curl -sS "http://127.0.0.1:18100/api/koshop-seller/$path" | head -c 500; echo; done
fi
