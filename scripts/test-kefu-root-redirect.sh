#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-https://kefu.mall.numbot.cn}"
BASE_URL="${BASE_URL%/}"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
pass() { printf 'PASS: %s\n' "$*"; }

root_headers="$tmp_dir/root.headers"
root_status="$(curl -sS -k --max-time 15 -D "$root_headers" -o /dev/null -w '%{http_code}' "$BASE_URL/")"
[[ "$root_status" == "302" ]] || fail "GET / expected 302, got $root_status"
root_location="$(awk 'BEGIN{IGNORECASE=1} /^Location:/ {sub(/\r$/, ""); sub(/^[^:]*:[[:space:]]*/, ""); print; exit}' "$root_headers")"
case "$root_location" in
  "/index.php/site_admin/user/login"|"https://kefu.mall.numbot.cn/index.php/site_admin/user/login") ;;
  *) fail "GET / Location expected operator login, got '$root_location'" ;;
esac
pass "Kefu root returns 302 to the operator login route"

login_html="$tmp_dir/login.html"
login_status="$(curl -sS -k --max-time 15 -o "$login_html" -w '%{http_code}' "$BASE_URL/index.php/site_admin/user/login")"
[[ "$login_status" == "200" ]] || fail "operator login expected 200, got $login_status"
grep -Eqi 'Please login|username|password' "$login_html" || fail "operator login form marker not found"
pass "operator login route renders"

protected_headers="$tmp_dir/protected.headers"
protected_status="$(curl -sS -k --max-time 15 -D "$protected_headers" -o /dev/null -w '%{http_code}' "$BASE_URL/index.php/site_admin/chat/list")"
[[ "$protected_status" == "302" ]] || fail "unauthenticated protected route expected 302, got $protected_status"
protected_location="$(awk 'BEGIN{IGNORECASE=1} /^Location:/ {sub(/\r$/, ""); sub(/^[^:]*:[[:space:]]*/, ""); print; exit}' "$protected_headers")"
[[ "$protected_location" == *"/index.php/site_admin/user/login"* ]] || fail "protected route did not redirect to login: '$protected_location'"
pass "protected chat route remains authenticated"

asset_ref="$(grep -Eo '(src|href)="[^"]+\.(css|js)(\?[^"]*)?"' "$login_html" | head -1 | cut -d '"' -f2 | cut -d '?' -f1 || true)"
[[ -n "$asset_ref" ]] || fail "no CSS/JS asset reference found in login HTML"
asset_status="$(curl -sS -k --max-time 15 -o /dev/null -w '%{http_code}' "$BASE_URL$asset_ref")"
[[ "$asset_status" == "200" ]] || fail "login static asset expected 200, got $asset_status ($asset_ref)"
pass "login static asset remains reachable"

for path in /settings/settings.ini.php /modules/lhkoshopchat/api.php; do
  status="$(curl -sS -k --max-time 15 -o /dev/null -w '%{http_code}' "$BASE_URL$path")"
  [[ "$status" == "403" ]] || fail "$path expected 403, got $status"
done
pass "sensitive settings and internal module PHP remain denied"

missing_status="$(curl -sS -k --max-time 15 -o /dev/null -w '%{http_code}' "$BASE_URL/__koshop_missing_asset__.css")"
[[ "$missing_status" == "404" ]] || fail "missing static asset expected 404, got $missing_status"
pass "missing static asset remains 404"

echo "Kefu operator-root route acceptance passed"
