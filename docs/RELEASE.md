# KoShop release process

## Unified version

The repository-level `VERSION` file is the KoShop product version. The first coordinated release candidate is `0.1.0`; component versions remain independently versioned and are recorded in the release manifest. Do not rewrite upstream component version files merely to make their numbers match the KoShop product version.

A release tag must be named `koshop-v<VERSION>`, for example `koshop-v0.1.0`. Pushing that tag runs the release workflow, which verifies the exact version and requires the tagged commit to be reachable from `main`, the latest exact main-push `koshop CI` run and all seven required jobs to have completed successfully, with no unresolved run for that commit. The technical CI gate is checked again immediately before publishing assets; PR-only checks and older successful runs cannot substitute. This does not replace any production gate below.

## Mandatory go/no-go checklist

Before rollout of the downstream callback network boundary, inventory configured upstream connection callback URLs (do not expose credentials, query strings, or fulfillment content in evidence). Explicitly migrate HTTP, private DNS/address, and non-standard-port destinations to public HTTPS on 443, or deliberately clear the callback and verify order polling fallback on the authorized real integration. Do not silently rewrite existing destinations or initiate new upstream orders with invalid legacy configuration.


Do not create a release tag until every production gate below has evidence attached to the release issue / deployment record:

- [ ] All required GitHub CI checks pass on the exact tagged commit.
- [ ] All mandatory blocking P0 issues are closed with reviewed production acceptance evidence. The release workflow independently checks blocker state before asset construction and again before publication; withdrawal protocol v2 issue #614 is currently a mandatory blocker.
- [ ] Affiliate withdrawal identity v2 is coordinated before any release that exposes withdrawal submission: verify the deployed public API requires `request_storage_version: 2`, the authenticated account-bound `request_scope`, and a canonical UUID `request_id`; verify Channel/Telegram withdrawal writes require the canonical request ID before OAuth identity provisioning. Keep the database unique request-key index and nullable legacy rows intact. See [withdrawal identity rollout](deploy/AFFILIATE_WITHDRAW_IDENTITY.md).
- [ ] On authorized staging, verify the actual browser migration and two-document IndexedDB transaction path, exact receipt recovery, unresolved-intent preservation, and old/cached frontend behavior. Old clients must remain read-only for new withdrawal creation while exact historical receipt lookup remains available; never clear localStorage, IndexedDB, initialization markers, or pending IDs to force an upgrade.
- [ ] Rehearse withdrawal-specific backup/restore and rollback with synthetic requests: restore the database including unique request keys and permanent abandon fences; confirm rollback never re-enables unkeyed/old-client writes. Do not perform a real payout as a deployment test. Attach read-only schema evidence and authorized staging results to the release record.
- [ ] Production database backup is complete and restore has been rehearsed.
- [ ] LHC database updater reports no pending required migrations or blocking index conflicts; stored DB_VERSION is 359. Capture the [read-only schema evidence](deploy/LHC_SCHEMA_ACCEPTANCE.md) from the actual authorized runtime.
- [ ] Ledger and media request-token columns use `utf8mb4_bin` (DB359, schedule the index rebuild during an approved maintenance window after backup). Idempotency ledger has the exact unique key `(chat_id, action, request_id)`; media manifest and unread cache tables/indexes match the deployment guide.
- [ ] Approve and validate chat ledger identity retention, compact fence policy and actual database/storage capacity before rollout; see [chat ledger retention](deploy/CHAT_LEDGER_RETENTION.md). No older deleting writer may remain active.
- [ ] PHP-FPM and CLI use the intended same LHC database; PHP-FPM and media reconciliation CLI resolve the upload directory to the same real path and mount. Capture the [read-only mount comparison](deploy/LHC_SCHEMA_ACCEPTANCE.md#compare-actual-upload-directory-and-mount) independently in both runtimes.
- [ ] Real shop text, card, image and video sends pass; a committed send with a lost HTTP response retries using the same request ID and produces exactly one message.
- [ ] Buyer pending-token storage upgrade: use the [buyer protocol rollout gate](deploy/BUYER_PENDING_PROTOCOL.md). verify actual supported browsers can use IndexedDB, one existing unresolved legacy key migrates once, two current tabs share one committed request token, and a late acknowledgement cannot clear a newer key. Establish a safe old/cached-client refresh or write gate before mixing versions; do not clear browser storage or downgrade the buyer client while pending new-format tokens remain unresolved.
- [ ] Media reconciliation has been manually exercised with a controlled stale fixture; attached and recent media remain intact. The timer stays disabled until manual verification passes.
- [ ] 8- and 16-session seller polling has been measured through the real BFF/PHP-FPM/LHC ORM path. Record end-to-end P50/P95/P99, errors/timeouts, SQL count, cache refreshes and lock waits. Use the [bounded seller HTTP acceptance harness](deploy/SELLER_HTTP_ACCEPTANCE.md) in the explicitly authorized test environment; record server-side metrics separately. Also exercise expanded inbox windows, failed expansion retry and removal of rows no longer authorized or matching the filter.
- [ ] Upload proxy size limits and timeouts have been verified on the production route.
- [ ] Account and authorization acceptance is complete on the authorized actual runtime: two API instances, revocation, TOTP, controlled email delivery, and database/performance evidence. Follow [account acceptance](deploy/AUTH_ACCOUNT_ACCEPTANCE.md).
- [ ] Upgrade and rollback have been rehearsed from a production-like backup, including code, database and uploaded media.

Synthetic MariaDB benchmarks and GitHub CI are necessary but do not replace the production checks above.

## Release assets

The automated workflow publishes:

- A source archive for the exact tagged commit.
- A Linux amd64 and arm64 Dujiao-Next API binary.
- Built buyer, admin and seller frontend assets.
- A manifest containing the KoShop version, source commit and component version metadata.
- SHA-256 checksums for every release asset.

The archive is a deployment input, not an automatic production deployment. Operators must follow the host-specific deployment and database migration instructions. Never package secrets, production environment files, database dumps, customer uploads or runtime state.

## Rollback

Before upgrading, snapshot the deployed source/release directory, database and upload storage. Roll back code and frontend assets as a matched release set. Database rollback must use a verified database restore; do not lower the LHC version marker or reverse schema changes manually. Preserve uploaded media and restore it only from the matching backup if the upgrade altered it. Validate BFF health, LHC authentication, storefront, admin and seller send/read paths after either upgrade or rollback.
