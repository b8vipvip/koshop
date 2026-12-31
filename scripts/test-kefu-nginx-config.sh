#!/usr/bin/env bash
set -euo pipefail

config="deploy/nginx/kefu.mall.numbot.cn.conf"
[[ -f "$config" ]] || { echo "Missing Kefu Nginx config template" >&2; exit 1; }

grep -Fq 'server_name kefu.mall.numbot.cn;' "$config"
grep -Fq 'location = / {' "$config"
grep -Fq 'return 302 /index.php/site_admin/user/login;' "$config"
grep -Fq 'location / { try_files $uri $uri/ /index.php?$query_string; }' "$config"
grep -Fq 'location ~* ^/(?:settings|cli|doc|tests|cache|lib|ezcomponents)/ { deny all; }' "$config"
grep -Fq 'location ~* ^/modules/.*\.php(?:/|$) { deny all; }' "$config"
grep -Fq 'fastcgi_pass 127.0.0.1:19082;' "$config"

# The exact root location must be present before the generic PHP/front-controller
# handling and must not change the staff login or protected application routes.
root_line="$(grep -nF 'location = / {' "$config" | cut -d: -f1)"
front_line="$(grep -nF 'location / { try_files' "$config" | cut -d: -f1)"
php_line="$(grep -nF 'location ~ \.php(/|$)' "$config" | cut -d: -f1)"
(( root_line < front_line && root_line < php_line ))

echo "Kefu Nginx operator-root config regression passed"
