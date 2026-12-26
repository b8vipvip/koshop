-- Read-only MariaDB schema and integrity evidence for affiliate withdrawal identity v2.
-- Run with a read-only database account against the authorized staging database.
-- Results contain aggregate counts only; no request IDs, payout accounts, or user data.

SELECT
  'request_key_nullable_varchar_64' AS check_name,
  CASE WHEN COUNT(*) = 1 THEN 'PASS' ELSE 'FAIL' END AS result
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'affiliate_withdraw_requests'
  AND COLUMN_NAME = 'request_key'
  AND DATA_TYPE = 'varchar'
  AND CHARACTER_MAXIMUM_LENGTH = 64
  AND IS_NULLABLE = 'YES'
UNION ALL
SELECT
  'request_digest_varchar_64',
  CASE WHEN COUNT(*) = 1 THEN 'PASS' ELSE 'FAIL' END
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'affiliate_withdraw_requests'
  AND COLUMN_NAME = 'request_digest'
  AND DATA_TYPE = 'varchar'
  AND CHARACTER_MAXIMUM_LENGTH = 64
UNION ALL
SELECT
  'unique_index_exactly_request_key',
  CASE WHEN COUNT(*) = 1 AND MAX(NON_UNIQUE) = 0
         AND MAX(COLUMN_NAME) = 'request_key' AND MAX(SEQ_IN_INDEX) = 1
         AND MAX(SUB_PART) IS NULL
       THEN 'PASS' ELSE 'FAIL' END
FROM information_schema.STATISTICS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'affiliate_withdraw_requests'
  AND INDEX_NAME = 'idx_affiliate_withdraw_request_key';

SELECT
  'withdrawal_and_commission_tables_innodb' AS check_name,
  CASE WHEN COUNT(*) = 2 AND SUM(ENGINE = 'InnoDB') = 2
       THEN 'PASS' ELSE 'FAIL' END AS result
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME IN ('affiliate_withdraw_requests', 'affiliate_commissions');

SELECT
  'malformed_keyed_request_identity' AS metric,
  COUNT(*) AS row_count
FROM affiliate_withdraw_requests
WHERE request_key IS NOT NULL
  AND (
    BINARY request_key NOT REGEXP '^[0-9a-f]{64}
    OR (
      BINARY COALESCE(request_digest, '') = BINARY 'withdraw_abandon_fence_v1'
      AND BINARY status <> BINARY 'abandoned_before_submit'
    )
    OR (
      BINARY COALESCE(request_digest, '') <> BINARY 'withdraw_abandon_fence_v1'
      AND BINARY COALESCE(request_digest, '') NOT REGEXP '^[0-9a-f]{64}
    )
  )
UNION ALL
SELECT
  'legacy_null_request_keys',
  COUNT(*)
FROM affiliate_withdraw_requests
WHERE request_key IS NULL
UNION ALL
SELECT
  'duplicate_non_null_request_keys',
  COUNT(*)
FROM (
  SELECT request_key
  FROM affiliate_withdraw_requests
  WHERE request_key IS NOT NULL
  GROUP BY request_key
  HAVING COUNT(*) > 1
) AS duplicate_keys
UNION ALL
SELECT
  'malformed_or_commission_bound_abandon_fences',
  COUNT(*)
FROM affiliate_withdraw_requests AS w
LEFT JOIN affiliate_commissions AS c
  ON c.withdraw_request_id = w.id
WHERE w.status = 'abandoned_before_submit'
  AND (
    BINARY w.status <> BINARY 'abandoned_before_submit'
    OR
    w.deleted_at IS NULL
    OR w.request_key IS NULL
    OR BINARY w.request_key NOT REGEXP '^[0-9a-f]{64}
    OR BINARY COALESCE(w.request_digest, '') <> BINARY 'withdraw_abandon_fence_v1'
    OR COALESCE(w.amount, -1) <> 0
    OR w.channel IS NULL OR w.channel <> ''
    OR w.account IS NULL OR w.account <> ''
    OR w.processed_by IS NOT NULL
    OR w.processed_at IS NOT NULL
    OR c.id IS NOT NULL
  );

    OR (
      COALESCE(request_digest, '') = 'withdraw_abandon_fence_v1'
      AND status <> 'abandoned_before_submit'
    )
    OR (
      COALESCE(request_digest, '') <> 'withdraw_abandon_fence_v1'
      AND COALESCE(request_digest, '') NOT REGEXP '^[0-9a-f]{64}$'
    )
  )
UNION ALL
SELECT
  'legacy_null_request_keys',
  COUNT(*)
FROM affiliate_withdraw_requests
WHERE request_key IS NULL
UNION ALL
SELECT
  'duplicate_non_null_request_keys',
  COUNT(*)
FROM (
  SELECT request_key
  FROM affiliate_withdraw_requests
  WHERE request_key IS NOT NULL
  GROUP BY request_key
  HAVING COUNT(*) > 1
) AS duplicate_keys
UNION ALL
SELECT
  'malformed_or_commission_bound_abandon_fences',
  COUNT(*)
FROM affiliate_withdraw_requests AS w
LEFT JOIN affiliate_commissions AS c
  ON c.withdraw_request_id = w.id
WHERE w.status = 'abandoned_before_submit'
  AND (
    w.deleted_at IS NULL
    OR w.request_key IS NULL
    OR w.request_key NOT REGEXP '^[0-9a-f]{64}$'
    OR COALESCE(w.request_digest, '') <> 'withdraw_abandon_fence_v1'
    OR COALESCE(w.amount, -1) <> 0
    OR w.channel IS NULL OR w.channel <> ''
    OR w.account IS NULL OR w.account <> ''
    OR w.processed_by IS NOT NULL
    OR w.processed_at IS NOT NULL
    OR c.id IS NOT NULL
  );

    )
  )
UNION ALL
SELECT
  'legacy_null_request_keys',
  COUNT(*)
FROM affiliate_withdraw_requests
WHERE request_key IS NULL
UNION ALL
SELECT
  'duplicate_non_null_request_keys',
  COUNT(*)
FROM (
  SELECT request_key
  FROM affiliate_withdraw_requests
  WHERE request_key IS NOT NULL
  GROUP BY request_key
  HAVING COUNT(*) > 1
) AS duplicate_keys
UNION ALL
SELECT
  'malformed_or_commission_bound_abandon_fences',
  COUNT(*)
FROM affiliate_withdraw_requests AS w
LEFT JOIN affiliate_commissions AS c
  ON c.withdraw_request_id = w.id
WHERE w.status = 'abandoned_before_submit'
  AND (
    w.deleted_at IS NULL
    OR w.request_key IS NULL
    OR w.request_key NOT REGEXP '^[0-9a-f]{64}$'
    OR COALESCE(w.request_digest, '') <> 'withdraw_abandon_fence_v1'
    OR COALESCE(w.amount, -1) <> 0
    OR w.channel IS NULL OR w.channel <> ''
    OR w.account IS NULL OR w.account <> ''
    OR w.processed_by IS NOT NULL
    OR w.processed_at IS NOT NULL
    OR c.id IS NOT NULL
  );

    OR (
      COALESCE(request_digest, '') = 'withdraw_abandon_fence_v1'
      AND status <> 'abandoned_before_submit'
    )
    OR (
      COALESCE(request_digest, '') <> 'withdraw_abandon_fence_v1'
      AND COALESCE(request_digest, '') NOT REGEXP '^[0-9a-f]{64}$'
    )
  )
UNION ALL
SELECT
  'legacy_null_request_keys',
  COUNT(*)
FROM affiliate_withdraw_requests
WHERE request_key IS NULL
UNION ALL
SELECT
  'duplicate_non_null_request_keys',
  COUNT(*)
FROM (
  SELECT request_key
  FROM affiliate_withdraw_requests
  WHERE request_key IS NOT NULL
  GROUP BY request_key
  HAVING COUNT(*) > 1
) AS duplicate_keys
UNION ALL
SELECT
  'malformed_or_commission_bound_abandon_fences',
  COUNT(*)
FROM affiliate_withdraw_requests AS w
LEFT JOIN affiliate_commissions AS c
  ON c.withdraw_request_id = w.id
WHERE w.status = 'abandoned_before_submit'
  AND (
    w.deleted_at IS NULL
    OR w.request_key IS NULL
    OR w.request_key NOT REGEXP '^[0-9a-f]{64}$'
    OR COALESCE(w.request_digest, '') <> 'withdraw_abandon_fence_v1'
    OR COALESCE(w.amount, -1) <> 0
    OR w.channel IS NULL OR w.channel <> ''
    OR w.account IS NULL OR w.account <> ''
    OR w.processed_by IS NOT NULL
    OR w.processed_at IS NOT NULL
    OR c.id IS NOT NULL
  );

    OR COALESCE(w.request_digest, '') <> 'withdraw_abandon_fence_v1'
    OR COALESCE(w.amount, -1) <> 0
    OR w.channel IS NULL OR w.channel <> ''
    OR w.account IS NULL OR w.account <> ''
    OR w.processed_by IS NOT NULL
    OR w.processed_at IS NOT NULL
    OR c.id IS NOT NULL
  );

    OR (
      COALESCE(request_digest, '') = 'withdraw_abandon_fence_v1'
      AND status <> 'abandoned_before_submit'
    )
    OR (
      COALESCE(request_digest, '') <> 'withdraw_abandon_fence_v1'
      AND COALESCE(request_digest, '') NOT REGEXP '^[0-9a-f]{64}$'
    )
  )
UNION ALL
SELECT
  'legacy_null_request_keys',
  COUNT(*)
FROM affiliate_withdraw_requests
WHERE request_key IS NULL
UNION ALL
SELECT
  'duplicate_non_null_request_keys',
  COUNT(*)
FROM (
  SELECT request_key
  FROM affiliate_withdraw_requests
  WHERE request_key IS NOT NULL
  GROUP BY request_key
  HAVING COUNT(*) > 1
) AS duplicate_keys
UNION ALL
SELECT
  'malformed_or_commission_bound_abandon_fences',
  COUNT(*)
FROM affiliate_withdraw_requests AS w
LEFT JOIN affiliate_commissions AS c
  ON c.withdraw_request_id = w.id
WHERE w.status = 'abandoned_before_submit'
  AND (
    w.deleted_at IS NULL
    OR w.request_key IS NULL
    OR w.request_key NOT REGEXP '^[0-9a-f]{64}$'
    OR COALESCE(w.request_digest, '') <> 'withdraw_abandon_fence_v1'
    OR COALESCE(w.amount, -1) <> 0
    OR w.channel IS NULL OR w.channel <> ''
    OR w.account IS NULL OR w.account <> ''
    OR w.processed_by IS NOT NULL
    OR w.processed_at IS NOT NULL
    OR c.id IS NOT NULL
  );

    )
  )
UNION ALL
SELECT
  'legacy_null_request_keys',
  COUNT(*)
FROM affiliate_withdraw_requests
WHERE request_key IS NULL
UNION ALL
SELECT
  'duplicate_non_null_request_keys',
  COUNT(*)
FROM (
  SELECT request_key
  FROM affiliate_withdraw_requests
  WHERE request_key IS NOT NULL
  GROUP BY request_key
  HAVING COUNT(*) > 1
) AS duplicate_keys
UNION ALL
SELECT
  'malformed_or_commission_bound_abandon_fences',
  COUNT(*)
FROM affiliate_withdraw_requests AS w
LEFT JOIN affiliate_commissions AS c
  ON c.withdraw_request_id = w.id
WHERE w.status = 'abandoned_before_submit'
  AND (
    w.deleted_at IS NULL
    OR w.request_key IS NULL
    OR w.request_key NOT REGEXP '^[0-9a-f]{64}$'
    OR COALESCE(w.request_digest, '') <> 'withdraw_abandon_fence_v1'
    OR COALESCE(w.amount, -1) <> 0
    OR w.channel IS NULL OR w.channel <> ''
    OR w.account IS NULL OR w.account <> ''
    OR w.processed_by IS NOT NULL
    OR w.processed_at IS NOT NULL
    OR c.id IS NOT NULL
  );

    OR (
      COALESCE(request_digest, '') = 'withdraw_abandon_fence_v1'
      AND status <> 'abandoned_before_submit'
    )
    OR (
      COALESCE(request_digest, '') <> 'withdraw_abandon_fence_v1'
      AND COALESCE(request_digest, '') NOT REGEXP '^[0-9a-f]{64}$'
    )
  )
UNION ALL
SELECT
  'legacy_null_request_keys',
  COUNT(*)
FROM affiliate_withdraw_requests
WHERE request_key IS NULL
UNION ALL
SELECT
  'duplicate_non_null_request_keys',
  COUNT(*)
FROM (
  SELECT request_key
  FROM affiliate_withdraw_requests
  WHERE request_key IS NOT NULL
  GROUP BY request_key
  HAVING COUNT(*) > 1
) AS duplicate_keys
UNION ALL
SELECT
  'malformed_or_commission_bound_abandon_fences',
  COUNT(*)
FROM affiliate_withdraw_requests AS w
LEFT JOIN affiliate_commissions AS c
  ON c.withdraw_request_id = w.id
WHERE w.status = 'abandoned_before_submit'
  AND (
    w.deleted_at IS NULL
    OR w.request_key IS NULL
    OR w.request_key NOT REGEXP '^[0-9a-f]{64}$'
    OR COALESCE(w.request_digest, '') <> 'withdraw_abandon_fence_v1'
    OR COALESCE(w.amount, -1) <> 0
    OR w.channel IS NULL OR w.channel <> ''
    OR w.account IS NULL OR w.account <> ''
    OR w.processed_by IS NOT NULL
    OR w.processed_at IS NOT NULL
    OR c.id IS NOT NULL
  );
