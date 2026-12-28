# SQLite withdrawal identity v2 preflight

The production Dujiao API may use SQLite even when the isolated MariaDB release
fixture is used in CI. Do not run the MariaDB-only
[`AFFILIATE_WITHDRAW_SCHEMA_CHECK.sql`](AFFILIATE_WITHDRAW_SCHEMA_CHECK.sql)
against SQLite.

Run the standard-library-only checker against an authorized SQLite database
copy or through the approved read-only production procedure:

```sh
python3 scripts/check-affiliate-withdraw-sqlite.py /path/to/dujiao.db
```

The checker opens the database with SQLite URI `mode=ro`, enables
`PRAGMA query_only=ON`, starts a read transaction, and performs no writes,
migration, repair, or backfill. It verifies:

- `request_key` and `request_digest` are nullable `VARCHAR(64)` columns.
- `idx_affiliate_withdraw_request_key` is a non-partial unique index over
  exactly `request_key`.
- SQLite `integrity_check` succeeds.
- Keyed identities and digests are lowercase 64-character hexadecimal values,
  except the exact `withdraw_abandon_fence_v1` digest paired with
  `abandoned_before_submit`.
- Duplicate keyed identities, orphaned non-empty digests on NULL-key legacy
  rows, malformed abandon fences, and commission-bound fences are zero.
- Legacy rows with NULL request key and NULL/empty digest are counted for
  information and preserved; they are not a failure.

Any failed schema/integrity check or non-zero blocking metric exits non-zero
and blocks rollout. Never use this report to repair or delete production rows.
A successful SQLite preflight does not replace the MariaDB staging checks,
old-client write rejection tests, browser multi-tab tests, protocol-v2
deployment coordination, or an application-level backup/rollback rehearsal.

Regression tests:

```sh
python3 scripts/test-check-affiliate-withdraw-sqlite.py
```
