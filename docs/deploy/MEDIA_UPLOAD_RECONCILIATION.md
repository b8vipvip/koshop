# Koshop seller media upload reconciliation

The LHC cron entry point is:

```sh
php cron.php -s site_admin -c cron/koshop_media_uploads
```

It reclaims only stale pending manifests (24-hour grace, at most 100 per run). Attached uploads are retained. Cleanup requires the per-upload guard file in the selected storage directory, and the guard is bound to that directory's filesystem device/inode identity. A copied guard on another directory or mount is not valid; a CLI process pointed at different storage must leave the manifest and files untouched. The cron exits non-zero when any cleanup item fails so systemd reports a failed run instead of silently treating a mismatch as success.


## Apply and verify the media manifest schema (existing installations)

The media API requires the `lh_koshop_media_uploads` table (the application reports this prerequisite as DB_VERSION 357). A code deployment alone does not upgrade an existing production database.

1. Back up the LHC database before applying any schema change.
2. Deploy the version containing the media-manifest update check.
3. Open the LHC administration database-update page and apply the generated `lh_koshop_media_uploads` creation query if the table is reported missing. Fresh installations create this table from `cli/lib/install.php`; existing installations must apply the database-update query.
4. Verify the table and all three required indexes from the same production database used by PHP-FPM:

```sql
SHOW TABLES LIKE 'lh_koshop_media_uploads';
SHOW CREATE TABLE lh_koshop_media_uploads;
SHOW INDEX FROM lh_koshop_media_uploads;
SELECT state, COUNT(*) AS rows_count
FROM lh_koshop_media_uploads
GROUP BY state;
```

Expected indexes are the unique `upload_id`, `state_created` on `(state, created_at)`, and `chat_request` on `(chat_id, request_id)`. The fresh installer and existing-database update definitions are regression-tested for exact DDL parity.

Do not manually change an LHC version marker to make the API appear upgraded. If the database-update page does not offer the media table query, first confirm the deployed `lhupdate.php` and installer files are from the same release; do not enable media uploads or the reconciliation timer until the table and indexes are verified.

## Install the systemd timer

The repository provides:

- `deploy/systemd/koshop-media-reconcile.service`
- `deploy/systemd/koshop-media-reconcile.timer`
- `deploy/systemd/koshop-media-reconcile.env.example`

Before enabling the timer:

1. Back up the LHC database and upload directory.
2. Determine the effective upload directory used by the active PHP-FPM pool. If `KOSHOP_UPLOAD_DIR` is not set in that pool, the current application fallback resolves to `/var/www/live-helper-chat/var/koshop_uploads`.
3. Initialize `/etc/koshop/media-reconcile.env` only if it is absent, then edit it to set `KOSHOP_UPLOAD_DIR` to that exact absolute path. Keep existing settings; do not copy the example over an existing file. On a customized host the example path may not be correct.

   ```sh
   sudo install -d -m 0750 /etc/koshop
   if ! sudo test -e /etc/koshop/media-reconcile.env && ! sudo test -L /etc/koshop/media-reconcile.env; then
     sudo sh -c 'umask 027; set -C; cat "$1" > "$2"' sh \
       deploy/systemd/koshop-media-reconcile.env.example /etc/koshop/media-reconcile.env
   fi
   ```

   If the environment file is a symlink, check its target before editing; do not proceed with a dangling link. The cron now requires this variable to be explicitly set to an absolute path; it no longer silently falls back to a CLI-relative default. Missing, relative, non-existent or non-writable paths fail before claiming any manifest.
4. Confirm the PHP-FPM pool user/group and adjust `User`, `Group`, and `ReadWritePaths` in the service unit to match the deployed host. The CLI user must be able to read the LHC runtime configuration/database credentials and create/delete files in the same upload directory.
5. Confirm the CLI PHP version and extensions match the supported LHC runtime, and that the CLI process reads the same LHC database configuration as PHP-FPM.
6. After installing or editing the unit, run `sudo systemctl daemon-reload` and inspect `sudo systemctl cat koshop-media-reconcile.service`, including drop-ins. Confirm the environment file still supplies the configured directory, the service can write to it, and both PHP-FPM and the service resolve it to the same real directory and mount. Confirm the service and PHP-FPM use the same LHC database. Do not start the service if any of these differ. Run one manual reconciliation only after these checks pass:

```sh
sudo systemctl start koshop-media-reconcile.service
sudo journalctl -u koshop-media-reconcile.service -n 100 --no-pager
```

7. Inspect the log and service result. A directory mismatch or missing guard is a failed cleanup: the cron exits with status 1 and the manifest remains in state 2 for retry. A missing/invalid configured directory exits with status 2 before claiming rows. Confirm `removed_files`, `removed_rows`, and `failed` are plausible; verify attached media remains accessible and no recent upload is removed.
8. Only after successful manual verification, enable the hourly timer:

```sh
sudo systemctl enable --now koshop-media-reconcile.timer
systemctl list-timers koshop-media-reconcile.timer
```

## Important safety notes

- Do not enable the timer until PHP-FPM and CLI are proven to use the same real directory/mount and LHC database.
- The guard file prevents a CLI job pointed at another directory from consuming a manifest. A mismatch leaves rows retryable; it does not prove the configuration is correct.
- The service template defaults to `www-data`; change it to the actual PHP-FPM pool account on hosts that use another account.
- The 24-hour grace period is intentionally conservative. Do not lower it without a crash/retry test.
- Legacy manifests created before guard files existed, and older identity-less guards created before the device/inode binding change, are not automatically safe to reclaim. Inventory and reconcile them separately; do not delete them solely because they are old.
- This timer is intentionally not enabled by the application deploy script. Production operators must verify the host-specific paths, user, database and runtime first.
