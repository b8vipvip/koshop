#!/usr/bin/env python3
"""Read-only SQLite preflight for affiliate withdrawal request identity v2.

Usage:
  python3 scripts/check-affiliate-withdraw-sqlite.py /path/to/dujiao.db

The database is opened with mode=ro and PRAGMA query_only=ON. No schema
migration, repair, backfill, or data mutation is performed.
"""
from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path
from urllib.parse import quote


def fail(message: str) -> None:
    print(message, file=sys.stderr)
    raise SystemExit(2)


def main() -> int:
    if len(sys.argv) != 2:
        fail("usage: check-affiliate-withdraw-sqlite.py DATABASE_PATH")

    path = Path(sys.argv[1]).expanduser().resolve()
    if not path.is_file():
        fail(f"database file does not exist: {path}")

    uri = "file:" + quote(str(path), safe="/") + "?mode=ro"
    try:
        db = sqlite3.connect(uri, uri=True, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only = ON")
        db.execute("BEGIN")

        integrity = db.execute("PRAGMA integrity_check").fetchone()[0]
        tables = {
            row[0]
            for row in db.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        required = {"affiliate_withdraw_requests", "affiliate_commissions"}
        missing = sorted(required - tables)
        if missing:
            fail("missing required tables: " + ", ".join(missing))

        columns = {
            row["name"]: row
            for row in db.execute(
                "PRAGMA table_info(affiliate_withdraw_requests)"
            )
        }
        checks: dict[str, str] = {}
        for name in ("request_key", "request_digest"):
            col = columns.get(name)
            checks[name + "_nullable_varchar_64"] = (
                "PASS"
                if col is not None
                and str(col["type"]).lower().replace(" ", "") == "varchar(64)"
                and int(col["notnull"]) == 0
                else "FAIL"
            )

        indexes = db.execute(
            "PRAGMA index_list(affiliate_withdraw_requests)"
        ).fetchall()
        target = next(
            (row for row in indexes if row["name"] == "idx_affiliate_withdraw_request_key"),
            None,
        )
        index_columns = []
        if target is not None:
            index_columns = [
                row["name"]
                for row in db.execute(
                    "PRAGMA index_info(idx_affiliate_withdraw_request_key)"
                )
            ]
        checks["unique_index_exactly_request_key"] = (
            "PASS"
            if target is not None
            and int(target["unique"]) == 1
            and int(target["partial"]) == 0
            and index_columns == ["request_key"]
            else "FAIL"
        )

        def count(sql: str) -> int:
            return int(db.execute(sql).fetchone()[0])

        metrics = {
            "malformed_keyed_request_identities": count(
                """
                SELECT COUNT(*) FROM affiliate_withdraw_requests
                WHERE request_key IS NOT NULL AND (
                    length(request_key) <> 64
                    OR request_key GLOB '*[^0-9a-f]*'
                    OR request_digest IS NULL
                    OR (
                        request_digest = 'withdraw_abandon_fence_v1'
                        AND status <> 'abandoned_before_submit'
                    )
                    OR (
                        request_digest <> 'withdraw_abandon_fence_v1'
                        AND (
                            length(request_digest) <> 64
                            OR request_digest GLOB '*[^0-9a-f]*'
                        )
                    )
                )
                """
            ),
            "legacy_null_request_keys": count(
                """
                SELECT COUNT(*) FROM affiliate_withdraw_requests
                WHERE request_key IS NULL
                """
            ),
            "orphaned_legacy_request_digests": count(
                """
                SELECT COUNT(*) FROM affiliate_withdraw_requests
                WHERE request_key IS NULL
                  AND COALESCE(request_digest, '') <> ''
                """
            ),
            "duplicate_non_null_request_keys": count(
                """
                SELECT COUNT(*) FROM (
                    SELECT request_key
                    FROM affiliate_withdraw_requests
                    WHERE request_key IS NOT NULL
                    GROUP BY request_key
                    HAVING COUNT(*) > 1
                )
                """
            ),
            "malformed_or_commission_bound_abandon_fences": count(
                """
                SELECT COUNT(*)
                FROM affiliate_withdraw_requests AS w
                LEFT JOIN affiliate_commissions AS c
                  ON c.withdraw_request_id = w.id
                WHERE w.status = 'abandoned_before_submit'
                  AND (
                    w.deleted_at IS NULL
                    OR w.affiliate_profile_id IS NULL
                    OR w.affiliate_profile_id = 0
                    OR w.request_key IS NULL
                    OR length(w.request_key) <> 64
                    OR w.request_key GLOB '*[^0-9a-f]*'
                    OR COALESCE(w.request_digest, '') <> 'withdraw_abandon_fence_v1'
                    OR COALESCE(w.amount, -1) <> 0
                    OR COALESCE(w.channel, '') <> ''
                    OR COALESCE(w.account, '') <> ''
                    OR w.processed_by IS NOT NULL
                    OR w.processed_at IS NOT NULL
                    OR COALESCE(w.reject_reason, '') <> ''
                    OR c.id IS NOT NULL
                  )
                """
            ),
        }

        checks["sqlite_integrity_check"] = (
            "PASS" if integrity == "ok" else "FAIL"
        )
        checks["required_tables"] = "PASS"
        result = {
            "database": str(path),
            "mode": "read-only",
            "checks": checks,
            "metrics": metrics,
        }
        print(json.dumps(result, indent=2, sort_keys=True))
        db.rollback()
        db.close()

        failed_checks = [name for name, value in checks.items() if value != "PASS"]
        blocking_metrics = [
            name for name, value in metrics.items()
            if name != "legacy_null_request_keys" and value != 0
        ]
        if failed_checks or blocking_metrics:
            print(
                "BLOCKED: failed checks="
                + ",".join(failed_checks)
                + " nonzero blocking metrics="
                + ",".join(blocking_metrics),
                file=sys.stderr,
            )
            return 1
        print("PREFLIGHT PASS (legacy NULL-key rows are informational and preserved)")
        return 0
    except sqlite3.Error as exc:
        fail(f"SQLite preflight failed: {exc}")


if __name__ == "__main__":
    raise SystemExit(main())
