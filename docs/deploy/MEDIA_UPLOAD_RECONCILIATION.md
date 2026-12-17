# Koshop seller media upload reconciliation

The LHC cron entry point is:

```sh
php cron.php -s site_admin -c cron/koshop_media_uploads
```

It reclaims only stale pending manifests (24-hour grace, at most 100 per run). Attached uploads are retained. Cleanup requires the per-upload guard file in the selected storage directory; a CLI process pointed at a different directory must leave the manifest and files untouched.

## Install the systemd timer

The repository provides:

- `deploy/systemd/koshop-media-reconcile.service`
- `deploy/systemd/koshop-media-reconcile.timer`
- `deploy/systemd/koshop-media-reconcile.env.example`

Before enabling the timer:

1. Back up the LHC database and upload directory.
2. Determine the effective upload directory used by the active PHP-FPM pool. If `KOSHOP_UPLOAD_DIR` is not set in that pool, the current application fallback resolves to `/var/www/live-helper-chat/var/koshop_uploads`.
3. Copy the example environment file to `/etc/koshop/media-reconcile.env` and set `KOSHOP_UPLOAD_DIR` to that exact absolute path. Do not assume the example path is correct for a customized installation.
4. Confirm the PHP-FPM pool user/group and adjust `User`, `Group`, and `ReadWritePaths` in the service unit to match the deployed host. The CLI user must be able to read the LHC runtime configuration/database credentials and create/delete files in the same upload directory.
5. Confirm the CLI PHP version and extensions match the supported LHC runtime, and that the CLI process reads the same LHC database configuration as PHP-FPM.
6. Run one manual reconciliation only after the directory and database have been verified:

```sh
sudo install -d -m 0750 /etc/koshop
sudo install -m 0640 deploy/systemd/koshop-media-reconcile.env.example /etc/koshop/media-reconcile.env
sudo systemctl daemon-reload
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
- The service template defaults to `www-data`; change it to the actual PHP-FPM pool account on hosts that use another account.
- The 24-hour grace period is intentionally conservative. Do not lower it without a crash/retry test.
- Legacy manifests created before guard files existed are not automatically safe to reclaim. Inventory and reconcile them separately; do not delete them solely because they are old.
- This timer is intentionally not enabled by the application deploy script. Production operators must verify the host-specific paths, user, database and runtime first.
