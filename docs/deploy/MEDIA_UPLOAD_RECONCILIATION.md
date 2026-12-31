# Koshop seller media upload reconciliation

The LHC cron entry point is:

```sh
php cron.php -s site_admin -c cron/koshop_media_uploads
```

It reclaims stale pending manifests (24-hour grace, at most 100 per run). Old **attached metadata only** is purged separately after the configured retention (default 30 days, at most 500 per run); attached media files and messages are never removed by this phase. Pending cleanup requires the per-upload guard file in the selected storage directory; a CLI process pointed at a different directory must leave the pending manifest and files untouched.

The attached metadata sweep now persists a bounded keyset checkpoint in an owned hidden internal row of the existing `lh_chat_config` table. It retries blocked guards on subsequent sweeps without modifying attachment timestamps, so permanently invalid rows do not monopolize a batch. This needs the ordinary LHC database user's permission to read/write that table; no additional schema migration is required. Do not overwrite or remove the owned checkpoint as part of normal cleanup. It stores scan progress only, not message content. An unexpected conflicting record or failed write must be investigated rather than silently bypassed.


## Apply and verify the media manifest schema (existing installations)

The media API requires the `lh_koshop_media_uploads` table (introduced in DB_VERSION 357); the current schema reconciler is DB_VERSION 359. A code deployment alone does not upgrade an existing production database.

1. Take and verify a backup of the LHC database before applying any schema change. Pause media cleanup and sends during the approved DB359 migration/index-rebuild window.
2. Deploy the exact release containing the media-manifest and request-token collation checks.
3. Open the LHC administration database-update page and apply all generated required migrations, including creation of `lh_koshop_media_uploads` if missing and the supported DB359 migration of **both** request-token columns to `utf8mb4_bin`. Fresh installations create the same definitions from `cli/lib/install.php`. Do not manually set the version marker or drop/rebuild unrelated indexes. After case-distinct tokens have been accepted, do not downgrade to the earlier case-insensitive collation in place; use the approved backup/restore or forward-repair procedure.
4. Verify the table and all four required secondary indexes from the same production database used by PHP-FPM:

```sql
SHOW TABLES LIKE 'lh_koshop_media_uploads';
SHOW CREATE TABLE lh_koshop_media_uploads;
SHOW INDEX FROM lh_koshop_media_uploads;
SHOW FULL COLUMNS FROM lh_koshop_media_uploads LIKE 'request_id';
SHOW FULL COLUMNS FROM lh_koshop_message_idempotency LIKE 'request_id';
SELECT state, COUNT(*) AS rows_count
FROM lh_koshop_media_uploads
GROUP BY state;
```

Expected indexes are the unique `upload_id`, `state_created` on `(state, created_at)`, `chat_request` on `(chat_id, request_id)`, and `state_updated` on `(state, updated_at, id)`. The updater checks contiguous ordered full columns, uniqueness, and BTREE index type, not just index names. A prefix-only index is a blocking conflict, even if its name and uniqueness match. Existing KoShop-owned tables must also have the required full columns, nullability, auto-increment/default semantics, unique primary key and InnoDB engine. Incompatible definitions are reported for manual repair; the updater does not seed or generally change an incompatible table. The explicit supported DB359 request-token collation migration is the exception and must be applied through the updater. Truly missing indexes are added by the update page; an existing same-name index with an incompatible definition is reported as a blocking schema conflict for manual repair and is never dropped/rebuilt automatically. The fresh installer and existing-database update definitions are regression-tested for exact DDL parity. The current updater is DB_VERSION 359; after deploying it, verify the database update page completes without schema conflicts. The stored version marker is deferred until every required migration and schema check succeeds, even if an upstream definition listed the marker earlier.

Both request-token columns must report `Collation = utf8mb4_bin`; an old case-insensitive collation is a failed acceptance check even if a version marker already says 359.

Do not manually change an LHC version marker to make the API appear upgraded. If the database-update page does not offer the media table query, first confirm the deployed `lhupdate.php` and installer files are from the same release; do not enable media uploads or the reconciliation timer until the table and indexes are verified.

## Containerized production note

The host-side unit must not invoke a host `/usr/bin/php` or assume a host checkout at `/var/www/live-helper-chat`. The production LHC runtime is the `koshop-lhc-php` container; the unit uses `docker exec` to run the cron command inside that container with the container's mounted LHC source, PHP extensions and database configuration. `KOSHOP_UPLOAD_DIR` in the environment file is the path **inside the container** (currently `/var/www/html/var/koshop_uploads`), not the host bind-mount source. The unit executes PHP as container user `www-data`; the host unit itself runs as root solely to access Docker.

The deployment safety regression `scripts/test-koshop-media-reconcile-systemd.sh` protects this contract. Keep the timer disabled until the runtime parity, backup, private durability probe and manual reconciliation steps below have all passed.

## Install the systemd timer

The repository provides:

- `deploy/systemd/koshop-media-reconcile.service`
- `deploy/systemd/koshop-media-reconcile.timer`
- `deploy/systemd/koshop-media-reconcile.env.example`

Before enabling the timer:

1. Back up the LHC database and upload directory.
2. Determine the effective upload directory used by the active PHP-FPM pool. If `KOSHOP_UPLOAD_DIR` is not set in that pool, the current application fallback resolves to `/var/www/html/var/koshop_uploads`. Explicitly configure the intended directory in the approved PHP-FPM runtime as well as the CLI: the private parity checker requires explicit configuration, not an assumed fallback.
3. Initialize `/etc/koshop/media-reconcile.env` only if it is absent, then edit it to set `KOSHOP_UPLOAD_DIR` to that exact absolute path. Keep existing settings; do not copy the example over an existing file. On a customized host the example path may not be correct.

   ```sh
   sudo install -d -m 0750 /etc/koshop
   if ! sudo test -e /etc/koshop/media-reconcile.env && ! sudo test -L /etc/koshop/media-reconcile.env; then
     sudo sh -c 'umask 027; set -C; cat "$1" > "$2"' sh \
       deploy/systemd/koshop-media-reconcile.env.example /etc/koshop/media-reconcile.env
   fi
   ```

   If the environment file is a symlink, check its target before editing; do not proceed with a dangling link.
4. The host systemd unit runs as `root` only to access the Docker socket; the cron PHP process runs inside the LHC container as `www-data`. Confirm that this container user can read the same LHC CLI configuration and create/delete files in the verified upload directory. Do not change the PHP-FPM pool user to match the host unit.
5. Confirm the CLI PHP version and extensions match the supported LHC runtime, and that the CLI process reads the same LHC database configuration as PHP-FPM.
6. Install the repository service and timer units under `/etc/systemd/system/`, and initialize `/etc/koshop/media-reconcile.env` only if absent. Set `KOSHOP_LHC_CONTAINER` to the actual container name and `KOSHOP_UPLOAD_DIR` to the verified **container-internal** absolute path. Do not copy the example over an existing operator-owned file. After installing or editing the unit, run `sudo systemctl daemon-reload` and inspect `sudo systemctl cat koshop-media-reconcile.service`, including drop-ins. Confirm the environment file still supplies the correct container and directory, the container CLI runs as `www-data`, and PHP-FPM and CLI resolve the same real directory/mount and LHC database. Do not start the service if any of these differ. Run one manual reconciliation only after these checks pass:

```sh
sudo systemctl start koshop-media-reconcile.service
sudo journalctl -u koshop-media-reconcile.service -n 100 --no-pager
```

7. Inspect the log. A directory mismatch is a failed cleanup, not a successful reclaim. Confirm `removed_files`, `removed_rows`, and `failed` are plausible; verify attached media remains accessible and no recent upload is removed.
8. Only after successful manual verification, enable the hourly timer:

```sh
sudo systemctl enable --now koshop-media-reconcile.timer
systemctl list-timers koshop-media-reconcile.timer
```

## Important safety notes

- Do not enable the timer until PHP-FPM and CLI are proven to use the same real directory/mount and LHC database.
- The guard file prevents a CLI job pointed at another directory from consuming a manifest. A mismatch leaves rows retryable; it does not prove the configuration is correct.
- The host systemd service runs as `root` for Docker socket access; the cron PHP process is explicitly executed inside the LHC container as `www-data`, matching the production PHP-FPM pool.
- The 24-hour grace period is intentionally conservative. Do not lower it without a crash/retry test.
- Legacy manifests created before guard files existed are not automatically safe to reclaim. Inventory and reconcile them separately; do not delete them solely because they are old.
- This timer is intentionally not enabled by the application deploy script. Production operators must verify the host-specific paths, user, database and runtime first.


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

- The stored LHC `version_updates` value is `359`; do not update the marker manually. The LHC database-update page must report no pending required migration or blocking index-definition conflict.
- `lh_koshop_message_idempotency` exists with a UNIQUE `chat_action_request(chat_id, action, request_id)` index and the `created_at` and `message_id` indexes. The unique index must be genuinely unique and have the exact ordered columns.
- `lh_koshop_media_uploads` exists with the unique `upload_id` index and exact `state_created(state,created_at)`, `chat_request(chat_id,request_id)`, and `state_updated(state,updated_at,id)` indexes.
- Both ledger and media manifest `request_id` columns use exact `utf8mb4_bin` collation. Confirm this after backup and the supported migration, before resuming sends/cleanup.
- `lh_koshop_unread_cache` exists and contains the singleton row `id=1`. Its freshness/generation fields must be readable; an absent table or row causes the application to fall back rather than proving the optimized cache is active.
- `lh_msg` retains the expected `chat_user_id_id(chat_id,user_id,id)` index used by the measured unread query plan.

Capture the same connection identity (`DATABASE()`, `@@hostname`, `@@port`) from the PHP-FPM application runtime and from the CLI cron runtime, without exposing credentials. They must resolve to the same intended database. Separately record `realpath(KOSHOP_UPLOAD_DIR)`, owner/group, permissions and mount identity from both PHP-FPM and CLI; a matching environment-variable string is not sufficient if symlinks or bind mounts resolve differently.

Use the private operator-only schema and upload parity evidence in [LHC_SCHEMA_ACCEPTANCE.md](LHC_SCHEMA_ACCEPTANCE.md), and separately confirm actual authorized upload-storage durability (file and Linux directory sync) before enabling sends or cleanup.

After schema, runtime parity and upload-storage capability are verified:

1. Keep the systemd timer disabled. Run one manual reconciliation with a backed-up database and upload directory.
2. Confirm the cron reports zero failed items and that no attached media, recent upload, thumbnail or referenced file is removed.
3. Verify one controlled stale pending upload is reclaimed and its manifest/guard are removed; do not use customer media as a test fixture. In a disposable production-like database with the timer disabled, also verify a batch of damaged attached guards does not starve a later clean attachment record, the sweep wraps to retry repaired guards, and neither attached media nor original attachment timestamps change. Do not intentionally damage customer guard files. A hosted MariaDB/SQLite test does not establish actual cron configuration or permissions.
4. Exercise seller text, card, image and video sends through the actual BFF/PHP-FPM/LHC path. Simulate a committed send whose HTTP response is lost, then retry the same request ID; verify exactly one LHC message and the original response is returned.
5. Run 8- and 16-session seller polling through the real BFF/PHP-FPM/LHC path using representative production-like data. Record end-to-end P50/P95/P99, timeout/error rate, SQL query count, cache refreshes and lock waits. The existing MariaDB synthetic benchmark excludes HTTP/BFF/PHP-FPM/LHC ORM and is not a production SLA.
6. Only after all checks pass, enable the hourly media reconciliation timer and monitor systemd failures and application logs.

Do not paste database credentials, session cookies, customer message contents or personal data into issue comments. Redact identifiers and report aggregate timings/counts only.
