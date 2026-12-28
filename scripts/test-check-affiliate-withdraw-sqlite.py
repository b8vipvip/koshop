#!/usr/bin/env python3
"""Regression tests for the read-only SQLite withdrawal identity preflight."""
from __future__ import annotations

import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CHECKER = ROOT / "scripts" / "check-affiliate-withdraw-sqlite.py"

SCHEMA = """
CREATE TABLE affiliate_withdraw_requests (
    id INTEGER PRIMARY KEY,
    affiliate_profile_id INTEGER,
    amount decimal(20,2) NOT NULL,
    channel varchar(50) NOT NULL,
    account varchar(255) NOT NULL,
    status varchar(32) NOT NULL,
    reject_reason varchar(255),
    processed_by INTEGER,
    processed_at datetime,
    created_at datetime,
    updated_at datetime,
    deleted_at datetime,
    request_key varchar(64) NULL,
    request_digest varchar(64) NULL
);
CREATE UNIQUE INDEX idx_affiliate_withdraw_request_key
ON affiliate_withdraw_requests(request_key);
CREATE TABLE affiliate_commissions (
    id INTEGER PRIMARY KEY,
    withdraw_request_id INTEGER
);
"""


class SQLitePreflightTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "dujiao.db"
        db = sqlite3.connect(self.path)
        db.executescript(SCHEMA)
        db.execute(
            """INSERT INTO affiliate_withdraw_requests
               (id, affiliate_profile_id, amount, channel, account, status,
                request_key, request_digest)
               VALUES (1, 10, 5, 'bank', 'masked', 'pending', ?, ?)""",
            ("a" * 64, "b" * 64),
        )
        db.execute(
            """INSERT INTO affiliate_withdraw_requests
               (id, affiliate_profile_id, amount, channel, account, status,
                request_key, request_digest, deleted_at)
               VALUES (2, 10, 0, '', '', 'abandoned_before_submit', ?, ?,
                       '2026-01-01')""",
            ("c" * 64, "withdraw_abandon_fence_v1"),
        )
        # Historical rows with NULL key and NULL/empty digest are valid and
        # informational; the checker must neither rewrite nor reject them.
        db.execute(
            """INSERT INTO affiliate_withdraw_requests
               (id, affiliate_profile_id, amount, channel, account, status,
                request_key, request_digest)
               VALUES (3, 10, 4, 'bank', 'masked', 'approved', NULL, NULL)"""
        )
        db.commit()
        db.close()

    def tearDown(self) -> None:
        self.temp.cleanup()

    def run_checker(self) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(CHECKER), str(self.path)],
            text=True,
            capture_output=True,
            check=False,
        )

    def test_valid_schema_legacy_row_and_abandon_fence_pass_without_writes(self) -> None:
        before = self.path.read_bytes()
        result = self.run_checker()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn('"legacy_null_request_keys": 1', result.stdout)
        self.assertIn('"malformed_or_commission_bound_abandon_fences": 0', result.stdout)
        self.assertEqual(self.path.read_bytes(), before)

    def test_orphaned_legacy_digest_blocks(self) -> None:
        db = sqlite3.connect(self.path)
        db.execute(
            """INSERT INTO affiliate_withdraw_requests
               (id, affiliate_profile_id, amount, channel, account, status,
                request_key, request_digest)
               VALUES (4, 10, 4, 'bank', 'masked', 'approved', NULL, ?)""",
            ("d" * 64,),
        )
        db.commit()
        db.close()
        result = self.run_checker()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('"orphaned_legacy_request_digests": 1', result.stdout)

    def test_malformed_keyed_digest_blocks(self) -> None:
        db = sqlite3.connect(self.path)
        db.execute(
            "UPDATE affiliate_withdraw_requests SET request_digest = 'not-a-digest' WHERE id = 1"
        )
        db.commit()
        db.close()
        result = self.run_checker()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('"malformed_keyed_request_identities": 1', result.stdout)

    def test_commission_bound_abandon_fence_blocks(self) -> None:
        db = sqlite3.connect(self.path)
        db.execute(
            "INSERT INTO affiliate_commissions (id, withdraw_request_id) VALUES (1, 2)"
        )
        db.commit()
        db.close()
        result = self.run_checker()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn('"malformed_or_commission_bound_abandon_fences": 1', result.stdout)


if __name__ == "__main__":
    unittest.main()
