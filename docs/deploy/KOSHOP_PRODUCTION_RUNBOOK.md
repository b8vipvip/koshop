# Koshop Production Deployment and Rollback Runbook

## Scope

This runbook covers the four production sites:

- Buyer storefront: `mall.numbot.cn`
- Admin console: `admin.mall.numbot.cn`
- Seller console: `sell.mall.numbot.cn`
- Live Helper Chat: `kefu.mall.numbot.cn`

It separates deployable code/static assets from persistent state and host-managed configuration.

## Before deployment

1. Confirm the target main commit and all required GitHub Actions checks are green.
2. Confirm `/opt/koshop/runtime/compose.yml` and its environment files are present; never print environment values.
3. Confirm the running services and health checks.
4. Create timestamped backups of:
   - Current LHC module controllers and eZ Cache storage files.
   - Buyer and seller static web roots, including `index.html`, assets and `.user.ini`.
   - LHC settings, uploads, logs, cache and database volumes using their established backup procedures.
5. Record the active Git SHA, Compose service image/container IDs, and backup SHA-256 checksums.

## Deploy ordering

1. Build JavaScript applications with Node 24 (host npm or the Node 24 container).
2. Sync LHC source without `rsync --delete`; preserve `settings/settings.ini.php`, `var/`, `cache/`, uploads and logs.
3. Restart the Compose `lhc-php` service to flush PHP OPcache.
4. Verify the buyer public-route OPTIONS preflight for `https://mall.numbot.cn`, including `Authorization`, `X-Koshop-Chat-Session` and `X-Koshop-Expected-Buyer-Id`.
5. Copy buyer static artifacts without deleting host-managed files.
6. Copy seller static artifacts to `/www/wwwroot/sell.mall.numbot.cn`, restart the Compose `seller-bff` service, and verify its authenticated deep health.
7. Check all four sites, public LHC preflight, PHP-FPM logs, eZ Cache autoload and seller BFF integrations.

## Rollback

### Buyer or seller static assets

Restore the previous web-root backup (including its prior `index.html`) and keep old hashed assets until the restored index is confirmed. Do not delete `.user.ini`, ACME files, uploads or unrelated host files.

### LHC PHP source

Restore the backed-up module files under the LHC web root, then restart Compose service `lhc-php`. Keep `settings/settings.ini.php`, `var/`, uploads, logs and database volumes untouched. Re-run PHP syntax, public OPTIONS preflight and BFF deep health.

### Seller BFF

Restore the previous source revision and seller static backup, then run:

```bash
docker compose -f /opt/koshop/runtime/compose.yml up -d --no-deps seller-bff
docker compose -f /opt/koshop/runtime/compose.yml restart seller-bff
```

Run the authenticated deep health check from inside the container. Never print the health token.

### Database and persistent state

A code rollback must not restore or delete MariaDB, Redis, SQLite state, BFF session state or LHC uploads. Database restore is a separate, explicitly approved recovery operation with a verified backup and isolated restore check.

## Completion criteria

A deployment is code/service-level complete only when:

- All four sites return their expected HTTP status.
- LHC PHP-FPM is healthy and PHP logs contain no new fatal/warning errors.
- eZ Cache required storage classes autoload.
- Buyer public-route preflight returns 204 with the exact allowed origin and required headers.
- Seller BFF deep health confirms writable state, Dujiao reachability and authenticated LHC.
- New static asset references return HTTP 200.

Real buyer/seller browser flows and product/order cards require real test accounts and non-empty authoritative product/order data. Synthetic fixtures must never be reported as real business-data acceptance.
