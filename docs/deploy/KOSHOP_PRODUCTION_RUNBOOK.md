# Koshop Production Deployment and Rollback Runbook

## Before deployment

1. Confirm the target main commit and all required GitHub Actions checks are green.
2. Confirm `/opt/koshop/runtime/compose.yml` and its host-local environment files exist; never print environment values.
3. Record the active Git SHA, Compose service image/container IDs and service health.
4. Create timestamped backups of the LHC controllers, buyer and seller static roots, and use the established backup procedure for LHC settings/uploads and database volumes. Record SHA-256 checksums.

## Deploy ordering

1. Build JavaScript applications with Node 24 (host npm or the Node 24 container).
2. Sync LHC source without `rsync --delete`; preserve `settings/settings.ini.php`, `var/`, uploads, logs and runtime cache data.
3. Restart Compose `lhc-php`; wait for `https://kefu.mall.numbot.cn/` to return successfully.
4. Run buyer public-route OPTIONS preflight for `https://mall.numbot.cn`, including `Authorization`, `X-Koshop-Chat-Session` and `X-Koshop-Expected-Buyer-Id`.
5. Copy buyer static artifacts without deleting host-managed files.
6. Build the seller SPA, restart Compose `seller-bff`, validate the Node 24 container mounts and run authenticated deep health.
7. Back up the seller static root, publish the seller SPA, and verify all four sites.

## Rollback

### Buyer or seller static assets

Restore the prior web-root backup (including its prior `index.html`). Keep `.user.ini`, ACME files, uploads and unrelated host-managed files intact.

### LHC PHP source

Restore the backed-up LHC module files, then restart Compose `lhc-php`. Keep `settings/settings.ini.php`, `var/`, uploads, logs, cache and database volumes untouched. Re-run PHP syntax, public OPTIONS preflight and BFF deep health.

### Seller BFF

Restore the previous server source revision and seller static backup, then run:

```bash
docker compose -f /opt/koshop/runtime/compose.yml up -d --no-deps seller-bff
docker compose -f /opt/koshop/runtime/compose.yml restart seller-bff
```

Run the authenticated deep health check from inside the container. Never print the health token.

### Persistent data

A code rollback must not restore or delete MariaDB, Redis, SQLite state, BFF session state or LHC uploads. Database restore is a separate, explicitly approved recovery operation with a verified backup and isolated restore check.

## Completion criteria

- Four sites return expected HTTP status.
- LHC PHP-FPM is healthy; no new PHP fatal/warning errors.
- eZ Cache File/FileArray autoload works.
- Buyer public OPTIONS returns 204 with the exact origin and all required headers.
- Seller BFF deep health confirms writable state, Dujiao reachability and authenticated LHC.
- New static asset references return HTTP 200.

Real buyer/seller browser flows and product/order cards require real test accounts and non-empty authoritative product/order data. Synthetic fixtures must not be reported as real business-data acceptance.
