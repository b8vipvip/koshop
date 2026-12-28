# Koshop Production Deployment

## Production runtime

The active production topology is:

- Buyer storefront: `mall.numbot.cn`, document root `/www/wwwroot/mall.numbot.cn`
- Admin console: `admin.mall.numbot.cn`
- Seller console: `sell.mall.numbot.cn`, document root `/www/wwwroot/sell.mall.numbot.cn`
- Live Helper Chat: `kefu.mall.numbot.cn`, LHC root `/www/wwwroot/kefu.mall.numbot.cn/lhc_web`
- Seller BFF Compose service: `seller-bff` in the host-local `runtime/compose.yml`
- LHC PHP-FPM Compose service: `lhc-php`
- BFF runtime: `node:24-alpine`, `node server.mjs`, workdir `/app`, host networking, port `18100`
- BFF source mount: `/opt/koshop/apps/koshop-seller-console/server:/app:ro`
- BFF durable state mount: `/var/lib/koshop-seller-bff:/state`

The Compose file and `runtime/seller-bff.env` are host-managed configuration. Do not commit them, print their values, or replace the running Compose service with a competing systemd unit.

## Deployment

From the production repository:

```bash
REPO=/opt/koshop \
KOSHOP_COMPOSE_FILE=/opt/koshop/runtime/compose.yml \
KOSHOP_SELLER_BFF_RUNTIME=compose \
BASE_REF=<previous-main-sha> \
TARGET_REF=<new-main-sha> \
bash deploy/deploy_koshop.sh
```

The script:

1. Builds buyer and seller frontends with host npm when available, otherwise with the Node 24 container.
2. Syncs LHC source without `rsync --delete`; it preserves `settings/settings.ini.php`, `var/`, uploads, logs and runtime data, and clears only compiled/cacheconfig entries.
3. Restarts Compose `lhc-php`, waits for the public LHC health URL, and verifies BFF-to-LHC authentication.
4. Verifies the buyer public-route OPTIONS preflight for `https://mall.numbot.cn`, including `Authorization`, `X-Koshop-Chat-Session` and `X-Koshop-Expected-Buyer-Id`.
5. Syncs buyer static artifacts to the configured buyer root without deleting host-managed files.
6. Builds the seller console, starts and restarts Compose `seller-bff`, verifies its image/command/network/mount/state contract, and waits for authenticated deep health.
7. Backs up the seller web root before syncing the new seller SPA. Host-managed `.user.ini` and unrelated files are preserved.

Runtime selection:

- `KOSHOP_SELLER_BFF_RUNTIME=auto` (default) selects Compose when the configured Compose file contains `seller-bff`; otherwise it uses the legacy systemd runtime.
- `KOSHOP_SELLER_BFF_RUNTIME=compose` requires the Compose service and fails closed if it is unavailable.
- `KOSHOP_SELLER_BFF_RUNTIME=systemd` explicitly selects the legacy host-managed service.

## Nginx contract

The active seller vhost must serve `sell.mall.numbot.cn` from `KOSHOP_SELLER_WEB_ROOT` and proxy `/api/koshop-seller/` to `http://127.0.0.1:18100` without appending a URI slash. It must preserve `Host: $host` and the public scheme.

The legacy Cloudflare-Tunnel/systemd template uses the explicit directive `proxy_set_header X-Forwarded-Proto https;` when TLS is terminated before the origin Nginx. The current production Compose vhost terminates TLS at Nginx and uses `proxy_set_header X-Forwarded-Proto $scheme;`, which resolves to `https` on its TLS listener. Keep this directive aligned with the actual TLS termination point.

## Configuration overrides

- `KOSHOP_COMPOSE_FILE`, `KOSHOP_SELLER_BFF_RUNTIME`, `KOSHOP_SELLER_BFF_STATE_DIR`
- `KOSHOP_SELLER_WEB_ROOT`, `KOSHOP_SELLER_NGINX_CONFIG`
- `KOSHOP_BUYER_WEB_ROOT`, `KOSHOP_LHC_WEB_ROOT`
- `KOSHOP_LHC_OWNER`, `KOSHOP_LHC_GROUP`, `KOSHOP_LHC_PHP_SERVICE`
- `KOSHOP_LHC_HEALTH_URL`, `KOSHOP_LHC_PHP_RESTART_COMMAND`

Compose-managed secrets must already be configured in the host environment. The deployment script does not print or rewrite the health token or integration credentials.

## Rollback

Before deployment, back up the buyer/seller web roots and LHC controller files. If a health check fails:

1. Restore the previous web-root backup, including its previous `index.html`.
2. Restore the previous LHC module source and restart Compose `lhc-php`.
3. Restore the previous seller server source revision, then run `docker compose -f "$KOSHOP_COMPOSE_FILE" up -d --no-deps seller-bff` followed by a service restart.
4. Re-run the public buyer preflight and authenticated BFF deep health.
5. Never delete or roll back BFF state, LHC uploads, `settings/settings.ini.php`, MariaDB, Redis or database volumes as part of a code-only rollback.
