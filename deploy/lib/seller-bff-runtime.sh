#!/usr/bin/env bash
set -euo pipefail

# Never deploy from a mixed or partially edited checkout. This check is
# deliberately read-only: operators must preserve and resolve their changes
# in a separate, reviewed step rather than having deployment stash/reset them.
assert_clean_deploy_source() {
  local repo="$1"
  local status

  if ! git -C "$repo" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "Refusing deployment: source is not a Git work tree: $repo" >&2
    return 1
  fi
  if ! status=$(git -C "$repo" status --porcelain=v1 --untracked-files=all); then
    echo "Refusing deployment: unable to inspect Git work tree: $repo" >&2
    return 1
  fi
  if [[ -n "$status" ]]; then
    echo "Refusing deployment: source work tree is not clean: $repo" >&2
    printf '%s\n' "$status" >&2
    return 1
  fi
}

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
  local requested_headers='Content-Type, Authorization, X-Koshop-Chat-Session, X-Koshop-Expected-Buyer-Id'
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
    /^HTTP\// { allowed_origin=""; content_type=authorization=session_header=expected_buyer_header=protocol_header=post_method=0; next }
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
          if(parts[i]=="x-koshop-expected-buyer-id")expected_buyer_header=1
          if(parts[i]=="x-koshop-chat-pending-protocol")protocol_header=1
        }
      }
    }
    END { exit !(allowed_origin==expected && content_type && authorization && session_header && expected_buyer_header && post_method && (require_protocol!="2" || protocol_header)) }
  ' "$headers"; then
    rm -f "$headers"
    echo "Buyer chat runtime has not confirmed the new header/origin; existing buyer frontend remains active." >&2
    return 1
  fi
  rm -f "$headers"
}


resolve_seller_bff_runtime() {
  local requested="${1:-auto}"
  local compose_file="${2:-}"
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


build_node_project() {
  local project_root="$1"
  [[ -f "$project_root/package-lock.json" ]] || { echo "Missing npm lockfile: $project_root/package-lock.json" >&2; return 1; }
  if command -v npm >/dev/null 2>&1; then
    (cd "$project_root" && npm ci && npm run build)
    return
  fi
  command -v docker >/dev/null 2>&1 || { echo "Node/npm is absent and Docker is unavailable for Node 24 build" >&2; return 1; }
  if ! docker image inspect node:24-alpine >/dev/null 2>&1; then docker pull node:24-alpine; fi
  docker run --rm --network=host -v "$project_root:/app" -w /app node:24-alpine sh -lc 'npm ci && npm run build'
}

sync_public_web_artifacts() {
  local source_dist="$1"
  local web_root="$2"
  [[ -f "$source_dist/index.html" ]] || { echo "Missing built web index: $source_dist/index.html" >&2; return 1; }
  install -d -m 755 "$web_root"
  rsync -a --exclude='/.user.ini' "$source_dist/" "$web_root/"
}

assert_compose_service() {
  local compose_file="$1"
  local service="$2"
  [[ -f "$compose_file" ]] || { echo "Missing Compose file: $compose_file" >&2; return 1; }
  local project_dir
  project_dir=$(dirname "$compose_file")
  docker compose --project-directory "$project_dir" -f "$compose_file" config --services | grep -Fxq "$service" || {
    echo "Compose service '$service' is missing from $compose_file" >&2
    return 1
  }
}

assert_seller_bff_compose_nginx() {
  local web_root="$1"
  local nginx_config="$2"
  [[ -f "$nginx_config" ]] || { echo "Missing active seller Nginx config: $nginx_config" >&2; return 1; }
  grep -Fq 'server_name sell.mall.numbot.cn;' "$nginx_config" || {
    echo "Seller Nginx config does not serve sell.mall.numbot.cn" >&2
    return 1
  }
  grep -Fq "root $web_root;" "$nginx_config" || {
    echo "Seller Nginx root does not match KOSHOP_SELLER_WEB_ROOT=$web_root" >&2
    return 1
  }
  grep -Fq 'proxy_pass http://127.0.0.1:18100;' "$nginx_config" &&
    grep -Fq 'proxy_set_header Host $host;' "$nginx_config" &&
    grep -Fq 'proxy_set_header X-Forwarded-Proto $scheme;' "$nginx_config" || {
      echo "Seller Nginx must preserve the BFF API prefix, Host and public scheme" >&2
      return 1
    }
}

assert_seller_bff_compose_container() {
  local compose_file="$1"
  local service="$2"
  local repo_root="$3"
  local state_dir="$4"
  local container_id spec server_root expected_state project_dir
  project_dir=$(dirname "$compose_file")
  container_id=$(docker compose --project-directory "$project_dir" -f "$compose_file" ps -q "$service")
  [[ -n "$container_id" ]] || { echo "Compose service '$service' has no running container" >&2; return 1; }
  server_root=$(realpath -m "$repo_root/apps/koshop-seller-console/server")
  expected_state=$(realpath -m "$state_dir")
  spec=$(docker inspect --format '{{.Config.Image}}|{{.Config.WorkingDir}}|{{join .Config.Cmd " "}}|{{.HostConfig.NetworkMode}}|{{range .Mounts}}{{.Source}}=>{{.Destination}}:{{.RW}};{{end}}' "$container_id")
  [[ "$spec" == *"node:24-alpine|/app|node server.mjs|host|"* ]] || {
    echo "Seller BFF Compose runtime must be Node 24, /app, node server.mjs and host networking" >&2
    return 1
  }
  [[ "$spec" == *"$server_root=>/app:false"* ]] || {
    echo "Seller BFF must bind-mount the current repository server read-only at /app" >&2
    return 1
  }
  [[ "$spec" == *"$expected_state=>/state:true"* ]] || {
    echo "Seller BFF must keep durable writable state at /state" >&2
    return 1
  }
}

verify_seller_bff_compose_health() {
  local compose_file="$1"
  local service="$2"
  local project_dir attempt
  project_dir=$(dirname "$compose_file")
  attempt=0
  until docker compose --project-directory "$project_dir" -f "$compose_file" exec -T "$service" node -e '
    const token=process.env.SELLER_BFF_HEALTH_TOKEN;
    const port=Number(process.env.PORT||18100);
    if(!token)process.exit(2);
    fetch("http://127.0.0.1:"+port+"/api/koshop-seller/health?deep=1",{headers:{"x-koshop-health-token":token},signal:AbortSignal.timeout(5000)})
      .then(async response=>{
        const health=await response.json();
        if(!response.ok||health.ok!==true||health.stateWritable!==true||
          health.integrations?.dujiao?.reachable!==true||health.integrations?.lhc?.authenticated!==true)process.exit(1);
      })
      .catch(()=>process.exit(1));
  '; do
    attempt=$((attempt+1))
    if [[ "$attempt" -ge 15 ]]; then
      echo "Seller BFF Compose authenticated deep health did not become ready" >&2
      return 1
    fi
    sleep 2
  done
  echo "Seller BFF Compose deep health: ok"
}

sync_lhc_customizations() {
  local source_root="$1"
  local web_root="$2"
  local owner="$3"
  local group="$4"
  [[ -n "$owner" ]] || owner=www
  [[ -n "$group" ]] || group=www
  [[ -d "$source_root" ]] || { echo "Missing LHC source tree: $source_root" >&2; return 1; }
  install -d -m 755 "$web_root"
  # Never delete live settings, uploads, logs, cache, or runtime data during a source sync.
  if [[ "$(id -u)" == 0 ]]; then
    rsync -a --chown="$owner:$group" --exclude='/settings/settings.ini.php' --exclude='/var/***' --exclude='/cache/***' "$source_root/" "$web_root/"
  else
    rsync -a --exclude='/settings/settings.ini.php' --exclude='/var/***' --exclude='/cache/***' "$source_root/" "$web_root/"
  fi
  install -d -m 755 "$web_root/cache/cacheconfig" "$web_root/cache/compiledtemplates"
  find "$web_root/cache/cacheconfig" "$web_root/cache/compiledtemplates" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
}

restart_compose_service() {
  local compose_file="$1"
  local service="$2"
  local project_dir
  project_dir=$(dirname "$compose_file")
  assert_compose_service "$compose_file" "$service"
  docker compose --project-directory "$project_dir" -f "$compose_file" restart "$service"
}

wait_for_http_url() {
  local url="$1"
  local attempt=0
  until curl --fail --silent --show-error --max-time 10 --output /dev/null "$url"; do
    attempt=$((attempt+1))
    if [[ "$attempt" -ge 15 ]]; then
      echo "HTTP health URL did not become ready: $url" >&2
      return 1
    fi
    sleep 2
  done
}

