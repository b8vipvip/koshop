#!/usr/bin/env bash
set -euo pipefail

sync_seller_bff_artifacts() {
  local source_root="$1"
  local deploy_root="$2"
  local app="apps/koshop-seller-console"

  [[ -d "$source_root/$app/dist" ]] || { echo "Missing built seller frontend: $source_root/$app/dist" >&2; return 1; }
  [[ -f "$source_root/$app/server/server.mjs" ]] || { echo "Missing seller BFF entrypoint: $source_root/$app/server/server.mjs" >&2; return 1; }

  install -d -m 755 "$deploy_root/$app/dist" "$deploy_root/$app/server"
  rsync -a --delete "$source_root/$app/dist/" "$deploy_root/$app/dist/"
  rsync -a --delete "$source_root/$app/server/" "$deploy_root/$app/server/"
}

prepare_seller_bff_state_dir() {
  local state_dir="$1"
  local service_user="$2"
  local service_group="$3"

  if [[ -L "$state_dir" ]]; then
    echo "Refusing symlink seller BFF state directory: $state_dir" >&2
    return 1
  fi

  install -d -o "$service_user" -g "$service_group" -m 700 "$state_dir"
  chown -R "$service_user:$service_group" "$state_dir"
  chmod 700 "$state_dir"
  find "$state_dir" -type f -exec chmod 600 {} +
}

assert_seller_bff_runtime_paths() {
  local deploy_root="$1"
  local systemd_unit="$2"
  local nginx_config="$3"
  local app="apps/koshop-seller-console"

  grep -Fqx "WorkingDirectory=$deploy_root/$app/server" "$systemd_unit" || {
    echo "Seller BFF systemd WorkingDirectory does not match DEPLOY_ROOT=$deploy_root" >&2
    return 1
  }
  grep -Fqx "root $deploy_root/$app/dist;" "$nginx_config" || {
    echo "Seller Nginx document root does not match DEPLOY_ROOT=$deploy_root" >&2
    return 1
  }
}
