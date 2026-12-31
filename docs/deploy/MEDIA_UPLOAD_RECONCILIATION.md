# Koshop seller media upload reconciliation

The LHC cron entry point is:

```sh
php cron.php -s site_admin -c cron/koshop_media_uploads
```

It reclaims stale pending manifests (24-hour grace, at most 100 per run). Old **attached metadata only** is purged separately after the configured retention (default 30 days, at most 500 per run); attached media files and messages are never removed by this phase. Pending cleanup requires the per-upload guard file in the selected storage directory; a CLI process pointed at a different directory must leave the pending manifest and files untouched.

## Containerized production deployment

The production LHC runtime is containerized. The host must not run an unrelated `/usr/bin/php` checkout or assume the example host path `/var/www/live-helper-chat`. The systemd service deliberately invokes the existing `koshop-lhc-php` container using Docker, then runs PHP CLI **inside that container** as `www-data`. This makes the cron job use the same mounted LHC source, PHP extensions, LHC database configuration and upload volume as PHP-FPM.

Repository units:

- `deploy/systemd/koshop-media-reconcile.service`
- `deploy/systemd/koshop-media-reconcile.timer`
- `deploy/systemd/koshop-media-reconcile.env.example`

The environment file is host-side systemd configuration. `KOSHOP_LHC_CONTAINER` must name the active LHC container. `KOSHOP_UPLOAD_DIR` is an **absolute path inside that container**, not a host path. It must equal the resolved directory passed to PHP-FPM and mounted writable by the container. The service runs as host root only to access the Docker socket; the actual cron PHP process runs as container user `www-data`.

Install only after verifying the container name, runtime, database and upload path:

1. Confirm the LHC container is running and healthy, and inspect its mounts. Confirm the host upload directory is a writable bind/volume mounted at the container upload path.
2. Confirm the PHP-FPM pool user/group and its `env[KOSHOP_UPLOAD_DIR]` setting. Resolve the container's Docker `KOSHOP_UPLOAD_DIR` value and compare it with a PHP CLI process launched inside the same container as `www-data`. They must resolve to the same absolute directory and writable mount.
3. Confirm the PHP CLI version/extensions inside the container match the PHP-FPM runtime, including PDO MySQL and `fsync`. The CLI must load the same LHC `cli/settings.ini` and database configuration used by cron. Verify `DATABASE()`, `@@hostname`, `@@port` and DB version from that CLI connection; never print credentials.
4. Back up and verify the LHC database and upload directory before enabling cleanup. Verify DB_VERSION 359, the media manifest and idempotency tables, their required indexes, and `utf8mb4_bin` request-token collations using [LHC_SCHEMA_ACCEPTANCE.md](LHC_SCHEMA_ACCEPTANCE.md).
5. Run the private synthetic upload durability probe against the configured directory. It creates one uniquely named temporary file, verifies file and Linux directory sync/readback, and removes only that exact file. A pass does not prove power-loss survival or database commit ordering.
6. Copy the unit and environment example to `/etc/systemd/system/koshop-media-reconcile.service`, `/etc/systemd/system/koshop-media-reconcile.timer`, and `/etc/koshop/media-reconcile.env`. Create the parent directory with restrictive permissions. Edit the environment file to the verified container name and container-internal upload path; do not overwrite an existing operator-owned file.
7. Run `systemctl daemon-reload`, inspect the effective unit and environment file, then run one manual reconciliation with the timer disabled:
   
   ```sh
   sudo systemctl start koshop-media-reconcile.service
   sudo journalctl -u koshop-media-reconcile.service -n 100 --no-pager
   ```

8. Confirm zero failed items, expected counts, no removal of attached media or recent uploads, and that PHP-FPM and CLI resolve to the same database and storage. Do not intentionally damage customer guard files. A mismatch is a failed cleanup, not a successful reclaim.
9. Only after successful manual verification, enable the hourly timer:
   
   ```sh
   sudo systemctl enable --now koshop-media-reconcile.timer
   systemctl list-timers koshop-media-reconcile.timer
   ```

The timer is intentionally not enabled by the application deploy script. Production operators must verify host-specific container, database, runtime and mount details first.

## Recovery and cleanup invariants

- A pending manifest is committed before files are moved; the guard file is synced before the manifest insert.
- The message insert and transition to attached state commit in one LHC PDO transaction.
- If process state or transaction outcome is uncertain, keep the guard/manifest for later reconciliation; never delete on an unknown commit result.
- Stale pending cleanup uses a 24-hour grace and a bounded batch of at most 100 rows.
- Attached metadata cleanup uses a bounded batch of at most 500 rows and a persistent keyset checkpoint. It never deletes message rows or attached media files.
- Legacy manifests created before guard files existed are not automatically safe to reclaim. Inventory and reconcile them separately; do not delete them solely because they are old.
- The service must run with the same LHC DB config and exact upload mount as PHP-FPM. A different database or path must fail closed and leave unresolved rows intact.

## Production acceptance for idempotency and unread polling

The application code and synthetic MariaDB regressions do not prove that an existing production LHC database has completed its migrations or that PHP-FPM, CLI cron and the seller BFF use the same runtime configuration. Before enabling media cleanup or treating seller-send/unread performance as accepted, capture the following from the **same production LHC database connection used by PHP-FPM**:

```sql
SELECT DATABASE() AS database_name, @@hostname AS database_host, @@port AS database_port;
SELECT value AS db_version
FROM lh_chat_config
WHERE identifier = 'version_updates';

SHOW CREATE TABLE lh_koshop_message_idempotency;
SHOW INDEX FROM lh_koshop_message_idempotency;
SHOW FULL COLUMNS FROM lh_koshop_message_idempotency LIKE 'request_id';

SHOW CREATE TABLE lh_koshop_media_uploads;
SHOW INDEX FROM lh_koshop_media_uploads;
SHOW FULL COLUMNS FROM lh_koshop_media_uploads LIKE 'request_id';

SHOW CREATE TABLE lh_koshop_unread_cache;
SELECT id, unread_count, refreshed_at, generation, refresh_count
FROM lh_koshop_unread_cache
WHERE id = 1;

SHOW INDEX FROM lh_msg;
```

Acceptance criteria:

- Stored LHC `version_updates` is `359`; do not update the marker manually. The LHC database-update page must report no pending required migration or blocking index-definition conflict.
- `lh_koshop_message_idempotency` has the unique `chat_action_request(chat_id, action, request_id)` index and the `created_at` and `message_id` indexes.
- `lh_koshop_media_uploads` has the unique `upload_id` index and exact `state_created(state,created_at)`, `chat_request(chat_id,request_id)`, and `state_updated(state,updated_at,id)` indexes.
- Both ledger and media manifest `request_id` columns use exact `utf8mb4_bin` collation.
- `lh_koshop_unread_cache` exists and contains singleton row `id=1`; its freshness/generation fields must be readable.
- `lh_msg` retains the `chat_user_id_id(chat_id,user_id,id)` index used by the measured unread query plan.
- Capture `DATABASE()`, `@@hostname`, `@@port` from the PHP-FPM and container CLI paths without exposing credentials; they must resolve to the same intended database.
- Confirm PHP-FPM and CLI resolve the same `KOSHOP_UPLOAD_DIR` real path and mount identity, and both use the same LHC settings file.

After schema, runtime parity and upload-storage capability are verified:

1. Keep the timer disabled. Run one manual reconciliation with a backed-up database and upload directory.
2. Confirm the cron reports zero failed items and no attached media, recent upload, thumbnail or referenced file is removed.
3. Exercise seller text, card, image and video sends through the actual BFF/PHP-FPM/LHC path. Simulate a committed send whose HTTP response is lost, then retry the same request ID; verify exactly one LHC message and the original response is returned.
4. Run 8- and 16-session seller polling through the real BFF/PHP-FPM/LHC path using representative production-like data. Record end-to-end P50/P95/P99, timeout/error rate, SQL query count, cache refreshes and lock waits.
5. Only after all checks pass, enable the hourly media reconciliation timer and monitor systemd failures and application logs.

Do not paste database credentials, session cookies, customer message contents or personal data into issue comments. Redact identifiers and report aggregate timings/counts only.
