# Seller Console Production Deployment

## Production runtime

The current production topology is Compose-managed, not host-systemd-managed:

- Static seller console: `/www/wwwroot/sell.mall.numbot.cn`
- Nginx site: `/www/server/panel/vhost/nginx/sell.mall.numbot.cn.conf`
- BFF Compose service: `seller-bff` in the host-local `runtime/compose.yml`
- Runtime: `node:24-alpine`, `node server.mjs`, workdir `/app`, host networking, port `18100`
- Source mount: `/opt/koshop/apps/koshop-seller-console/server:/app:ro`
- Durable state mount: `/var/lib/koshop-seller-bff:/state`
- Environment file: host-local `runtime/seller-bff.env`

The production Compose file and environment file are host-managed configuration. Do not commit them, print their values, or replace them with a systemd unit.

## Deploy

From the repository root on the production host:

```bash
REPO=/opt/koshop \
COMPOSE_FILE=/opt/koshop/runtime/compose.yml \
SELLER_BFF_RUNTIME=compose \
BASE_REF=<previous-main-sha> \
TARGET_REF=<new-main-sha> \
bash deploy/deploy_koshop.sh
```

The deployment script:

1. Builds the seller console with host npm when available, otherwise with the cached Node 24 container.
2. Copies `apps/koshop-seller-console/dist` into the configured seller web root without deleting host-managed files or older hashed assets.
3. Validates the active Nginx document root, domain, API proxy path, Host and public scheme.
4. Starts and restarts the Compose-managed BFF service; it does not install or enable systemd.
5. Verifies the container image, command, read-only source mount and writable state mount.
6. Runs authenticated deep health from inside the container. The health token is read only inside the container and is never printed.

The `auto` runtime mode selects Compose whenever the configured Compose file exists and contains the `seller-bff` service. If the Compose file is absent, it falls back to the legacy systemd runtime. Use `SELLER_BFF_RUNTIME=compose` to require Compose or `SELLER_BFF_RUNTIME=systemd` to explicitly pin the legacy path.

## Nginx contract

The active seller vhost must:

- Serve `sell.mall.numbot.cn` from the configured `SELLER_WEB_ROOT`.
- Proxy `/api/koshop-seller/` to `http://127.0.0.1:18100` without adding a trailing URI slash.
- Preserve `Host: $host` and `X-Forwarded-Proto: $scheme`.

The legacy systemd / Cloudflare-Tunnel template uses the explicit directive `proxy_set_header X-Forwarded-Proto https;` when TLS is terminated before the origin Nginx. The current production Compose vhost terminates TLS at Nginx and uses `$scheme`, which resolves to `https` on its TLS listener. Keep the directive aligned with the actual TLS termination point.

The deployment script checks these directives before publishing the new static build.

## Configuration

Override these variables only when the host layout differs:

- `COMPOSE_FILE`, `SELLER_BFF_SERVICE`, `SELLER_BFF_STATE_DIR`
- `SELLER_WEB_ROOT`, `SELLER_NGINX_CONFIG`
- `SELLER_BFF_RUNTIME=auto|compose|systemd`
- `LHC_WEB_ROOT`, `LHC_PHP_SERVICE`, `KOSHOP_LHC_HEALTH_URL`

The Compose environment must already contain the BFF health token and the Dujiao/LHC integration configuration. Do not generate a second token in a separate systemd environment file.

## Rollback

Before deployment, back up the current seller web root and record the running Compose image/container state. If the deep health check fails:

1. Restore the previous seller web-root files from the backup.
2. Restore the previous server source revision in the repository without touching the persistent `/var/lib/koshop-seller-bff` state.
3. Run `docker compose -f "$COMPOSE_FILE" up -d --no-deps seller-bff` and restart the service.
4. Re-run the authenticated deep health check.
5. Do not delete BFF state, session data, LHC uploads, or database volumes as part of a code rollback.
