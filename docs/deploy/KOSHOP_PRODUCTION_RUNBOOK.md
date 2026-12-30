# Koshop Production Deployment and Rollback Runbook

## Before deployment

1. Confirm the target main commit and all required GitHub Actions checks are green.
2. Confirm `/opt/koshop/runtime/compose.yml` and its host-local environment files exist; never print environment values.
3. Record the active Git SHA, Compose service image/container IDs and service health.
4. Create timestamped backups of the LHC controllers, buyer and seller static roots, and use the established backup procedure for LHC settings/uploads and database volumes. Record SHA-256 checksums.

## Deploy ordering

1. Build JavaScript applications with Node 24 (host npm or the Node 24 container).
2. Sync LHC source without `rsync --delete`; preserve `settings/settings.ini.php`, `var/`, uploads, logs and runtime cache data.
3. Restart Compose `lhc-php`; verify the explicit LHC operator login route `https://kefu.mall.numbot.cn/index.php/site_admin/user/login` returns HTTP 200 and contains the login form. Do not use the bare `/` response as the LHC health signal; its product-facing behavior is tracked separately in [Issue #681](https://github.com/b8vipvip/koshop/issues/681).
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

- Four sites return expected HTTP status; for Kefu, verify the operator login route and protected-route authentication separately (see below).
- LHC PHP-FPM is healthy; no new PHP fatal/warning errors.
- eZ Cache File/FileArray autoload works.
- Buyer public OPTIONS returns 204 with the exact origin and all required headers.
- Seller BFF deep health confirms writable state, Dujiao reachability and authenticated LHC.
- New static asset references return HTTP 200.

Real buyer/seller browser flows and product/order cards require real test accounts and non-empty authoritative product/order data. Synthetic fixtures must not be reported as real business-data acceptance.


## Kefu route and authentication acceptance

The Kefu virtual host serves Live Helper Chat (LHC). A successful HTTP response from the bare root path is not sufficient to prove that the operator workspace is usable: the current root response can render the default visitor page with the message "Chat is currently unavailable".

Until the product owner confirms the intended root-path destination, deployment checks must use explicit LHC routes and must not silently redefine `/`:

- Operator login page: `GET /index.php/site_admin/user/login` must return HTTP 200 and render the login form.
- Protected operator page: an unauthenticated `GET /index.php/site_admin/chat/list` must redirect (HTTP 302) to the LHC login route. A 200 response or direct access without authentication is not acceptable.
- Buyer-facing chat remains a separate API surface under `/index.php/chn/koshopchat/public/*`; its CORS, session, buyer identity and message authorization checks must remain unchanged.
- Root path `/`: record the actual status, final URL and visible page content. Its final expected destination is pending the product decision recorded in [Issue #681](https://github.com/b8vipvip/koshop/issues/681). Do not count a generic HTTP 200 or the default unavailable visitor page as a passing operator-workspace check.

Example read-only checks (do not submit credentials):

```bash
curl -sS -o /tmp/koshop-kefu-login.html -w 'login %{http_code} %{url_effective}\\n' \
  https://kefu.mall.numbot.cn/index.php/site_admin/user/login
curl -sS -o /dev/null -D /tmp/koshop-kefu-protected.headers -w 'protected %{http_code} %{url_effective}\\n' \
  https://kefu.mall.numbot.cn/index.php/site_admin/chat/list
grep -i '^Location:' /tmp/koshop-kefu-protected.headers
curl -sS -L -o /tmp/koshop-kefu-root.html -w 'root %{http_code} %{url_effective}\\n' \
  https://kefu.mall.numbot.cn/
```

Do not weaken LHC authentication, force its global online status, or alter buyer chat API routing to make these checks pass.
