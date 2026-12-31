#!/usr/bin/env bash
set -euo pipefail

deploy_script="deploy/deploy_koshop.sh"
expected="https://kefu.mall.numbot.cn/index.php/site_admin/user/login"

actual=$(sed -nE 's/^LHC_HEALTH_URL=\$\{KOSHOP_LHC_HEALTH_URL:-([^}]*)\}$/\1/p' "$deploy_script")
if [[ "$actual" != "$expected" ]]; then
  printf 'Expected LHC health route %s, got %s\n' "$expected" "$actual" >&2
  exit 1
fi

grep -Fq 'wait_for_http_url "$LHC_HEALTH_URL"' "$deploy_script" || {
  echo "LHC deploy path must wait for the configured operator-login health route" >&2
  exit 1
}

if grep -Fq 'LHC_HEALTH_URL=${KOSHOP_LHC_HEALTH_URL:-https://kefu.mall.numbot.cn/}' "$deploy_script"; then
  echo "The Kefu bare root must not be used as the LHC deployment health route" >&2
  exit 1
fi

echo "LHC operator-login health route regression passed"
