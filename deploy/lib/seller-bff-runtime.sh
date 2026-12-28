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
  awk -v expected="root $deploy_root/$app/dist;" '{line=$0; sub(/^[[:space:]]+/,"",line); sub(/[[:space:]]+$/,"",line); if(line==expected)found=1} END{exit !found}' "$nginx_config" || {
    echo "Seller Nginx document root does not match DEPLOY_ROOT=$deploy_root" >&2
    return 1
  }
  # A URI suffix on proxy_pass rewrites the matched location, while the BFF
  # requires the original /api/koshop-seller/ prefix. Verify the checked-in
  # tunnel route also forwards Host and the public scheme used by origin checks.
  if ! awk '
    { line=$0; sub(/#.*/,"",line); sub(/^[[:space:]]+/,"",line); sub(/[[:space:]]+$/,"",line) }
    !inside && line ~ /^location[[:space:]]+(\^~[[:space:]]+)?\/api\/koshop-seller\/[[:space:]]*\{[[:space:]]*$/ {
      inside=1; depth=1; locations++; next
    }
    inside {
      if (line ~ /^proxy_pass[[:space:]]+/) {
        proxies++; if(line ~ /^proxy_pass[[:space:]]+http:\/\/127\.0\.0\.1:18100;$/) correct++
      }
      if(line ~ /^proxy_set_header[[:space:]]+Host[[:space:]]+\$host;$/) hosts++
      if(line ~ /^proxy_set_header[[:space:]]+X-Forwarded-Proto[[:space:]]+https;$/) schemes++
      copy=line; opens=gsub(/\{/,"",copy); closes=gsub(/\}/,"",copy)
      depth+=opens-closes; if(depth<=0)inside=0
    }
    END { exit !(locations==1 && !inside && proxies==1 && correct==1 && hosts==1 && schemes==1) }
  ' "$nginx_config"; then
    echo "Seller Nginx API route must preserve /api/koshop-seller/, Host and public HTTPS scheme" >&2
    return 1
  fi
}

# A source sync does not prove that PHP-FPM/opcache is using the new code.
# Confirm the browser-facing OPTIONS endpoint permits all headers used by the
# new buyer chat client before activating the built frontend. No credentials.
verify_buyer_chat_header_runtime() {
  local url="$1"
  local origin="$2"
  local protocol="${3:-0}"
  local requested_headers='Content-Type, Authorization, X-Koshop-Chat-Session'
  if [[ "$protocol" == 2 ]]; then requested_headers+=', X-Koshop-Chat-Pending-Protocol'; elif [[ "$protocol" != 0 ]]; then return 1; fi
  local headers status
  if [[ ! "$url" =~ ^https?://[^[:space:]]+$ || "$url" == *'@'* || "$url" == *'?'* || "$url" == *'#'* ||
        ! "$origin" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; then
    echo "Invalid buyer chat preflight endpoint or origin; use a credential-free public URL." >&2
    return 1
  fi
  headers=$(mktemp) || return 1
  if ! status=$(curl --fail --silent --show-error --max-time 15 --proto '=http,https' \
      --request OPTIONS --header "Origin: $origin" --header 'Access-Control-Request-Method: POST' \
      --header "Access-Control-Request-Headers: $requested_headers" \
      --dump-header "$headers" --output /dev/null --write-out '%{http_code}' -- "$url"); then
    rm -f "$headers"
    echo "Buyer chat runtime preflight failed; existing buyer frontend remains active." >&2
    return 1
  fi
  if [[ "$status" != 204 ]] || ! awk -v expected="$origin" -v require_protocol="$protocol" '
    /^HTTP\// { allowed_origin=""; content_type=authorization=session_header=protocol_header=post_method=0; next }
    {
      line=$0; sub(/\r$/,"",line); pos=index(line,":")
      if(!pos)next
      key=tolower(substr(line,1,pos-1)); value=substr(line,pos+1)
      sub(/^[[:space:]]+/,"",value); sub(/[[:space:]]+$/,"",value)
      if(key=="access-control-allow-origin")allowed_origin=value
      if(key=="access-control-allow-methods"){
        count=split(tolower(value),methods,",")
        for(i=1;i<=count;i++){gsub(/[[:space:]]+/,"",methods[i]);if(methods[i]=="post")post_method=1}
      }
      if(key=="access-control-allow-headers"){
        total=split(tolower(value),parts,",")
        for(i=1;i<=total;i++){
          gsub(/[[:space:]]+/,"",parts[i])
          if(parts[i]=="content-type")content_type=1
          if(parts[i]=="authorization")authorization=1
          if(parts[i]=="x-koshop-chat-session")session_header=1
          if(parts[i]=="x-koshop-chat-pending-protocol")protocol_header=1
        }
      }
    }
    END { exit !(allowed_origin==expected && content_type && authorization && session_header && post_method && (require_protocol!="2" || protocol_header)) }
  ' "$headers"; then
    rm -f "$headers"
    echo "Buyer chat runtime has not confirmed the new header/origin; existing buyer frontend remains active." >&2
    return 1
  fi
  rm -f "$headers"
}


resolve_seller_bff_runtime() {
  local requested="\${1:-auto}"
  local compose_file="\${2:-}"
  local project_dir services
  case "$requested" in
    systemd) printf '%s\n' systemd; return 0 ;;
    compose|auto) ;;
    *) echo "Unsupported KOSHOP_SELLER_BFF_RUNTIME=$requested (expected auto, compose or systemd)" >&2; return 2 ;;
  esac
  if [[ ! -f "$compose_file" ]] || ! command -v docker >/dev/null 2>&1; then
    if [[ "$requested" == compose ]]; then
      echo "Compose runtime requested but Docker or compose file is unavailable: $compose_file" >&2
      return 1
    fi
    printf '%s\n' systemd
    return 0
  fi
  project_dir=$(dirname "$compose_file")
  if ! services=$(docker compose --project-directory "$project_dir" -f "$compose_file" config --services 2>/dev/null); then
    if [[ "$requested" == compose ]]; then echo "Unable to read seller BFF Compose configuration: $compose_file" >&2; return 1; fi
    printf '%s\n' systemd
    return 0
  fi
  if ! grep -qx 'seller-bff' <<<"$services"; then
    if [[ "$requested" == compose ]]; then echo "Compose file does not define seller-bff: $compose_file" >&2; return 1; fi
    printf '%s\n' systemd
    return 0
  fi
  printf '%s\n' compose
}
