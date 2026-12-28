<?php
declare(strict_types=1);

$dsn = getenv('KOSHOP_WITHDRAW_SCHEMA_DSN') ?: '';
$user = getenv('KOSHOP_WITHDRAW_SCHEMA_USER') ?: '';
$password = getenv('KOSHOP_WITHDRAW_SCHEMA_PASSWORD') ?: '';
if ($dsn === '' || $user === '') {
    fwrite(STDERR, "KOSHOP_WITHDRAW_SCHEMA_DSN and KOSHOP_WITHDRAW_SCHEMA_USER are required.\n");
    exit(2);
}

$pdo = new PDO($dsn, $user, $password, [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
    PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    PDO::MYSQL_ATTR_MULTI_STATEMENTS => true,
]);
$schema = 'koshop_withdraw_schema_ci_' . bin2hex(random_bytes(6));
if (!preg_match('/^[a-z0-9_]+$/', $schema)) {
    throw new RuntimeException('Generated fixture schema name is invalid.');
}
$pdo->exec("CREATE DATABASE `{$schema}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
try {
    $pdo->exec("USE `{$schema}`");
    $pdo->exec(<<<'SQL'
CREATE TABLE affiliate_withdraw_requests (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    affiliate_profile_id BIGINT UNSIGNED NOT NULL DEFAULT 1,
    request_key VARCHAR(64) NULL,
    request_digest VARCHAR(64) NULL,
    amount DECIMAL(20,2) NOT NULL DEFAULT 0,
    channel VARCHAR(50) NOT NULL DEFAULT '',
    account VARCHAR(255) NOT NULL DEFAULT '',
    status VARCHAR(32) NOT NULL,
    deleted_at DATETIME NULL,
    processed_by BIGINT UNSIGNED NULL,
    processed_at DATETIME NULL,
    reject_reason VARCHAR(255) NULL,
    UNIQUE KEY idx_affiliate_withdraw_request_key (request_key)
) ENGINE=InnoDB
SQL);
    $pdo->exec(<<<'SQL'
CREATE TABLE affiliate_commissions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    withdraw_request_id BIGINT UNSIGNED NULL
) ENGINE=InnoDB
SQL);

    $legacy = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (request_key, request_digest, amount, channel, account, status) VALUES (NULL, '', 7, 'bank', 'legacy-fixture', 'pending_review')");
    $legacy->execute();
    $legacyNullDigest = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (request_key, request_digest, amount, channel, account, status) VALUES (NULL, NULL, 7, 'bank', 'legacy-null-digest-fixture', 'pending_review')");
    $legacyNullDigest->execute();
    $key = str_repeat('a', 64);
    $digest = str_repeat('b', 64);
    $keyed = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (request_key, request_digest, amount, channel, account, status) VALUES (?, ?, 1, 'bank', 'keyed-fixture', 'pending_review')");
    $keyed->execute([$key, $digest]);
    $fenceKey = str_repeat('c', 64);
    $fence = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (request_key, request_digest, amount, channel, account, status, deleted_at) VALUES (?, 'withdraw_abandon_fence_v1', 0, '', '', 'abandoned_before_submit', UTC_TIMESTAMP())");
    $fence->execute([$fenceKey]);
    $validFenceId = (int)$pdo->lastInsertId();

    $sql = file_get_contents(__DIR__ . '/../docs/deploy/AFFILIATE_WITHDRAW_SCHEMA_CHECK.sql');
    if ($sql === false || trim($sql) === '') {
        throw new RuntimeException('Unable to read the withdrawal schema-check SQL.');
    }

    $runCheck = static function () use ($pdo, $sql): array {
        $before = serialize([
            $pdo->query('SELECT * FROM affiliate_withdraw_requests ORDER BY id')->fetchAll(PDO::FETCH_ASSOC),
            $pdo->query('SELECT * FROM affiliate_commissions ORDER BY id')->fetchAll(PDO::FETCH_ASSOC),
        ]);
        $statement = $pdo->query($sql);
        $sets = [];
        do {
            $rows = $statement->fetchAll();
            if ($rows !== []) {
                $sets[] = $rows;
            }
        } while ($statement->nextRowset());
        $after = serialize([
            $pdo->query('SELECT * FROM affiliate_withdraw_requests ORDER BY id')->fetchAll(PDO::FETCH_ASSOC),
            $pdo->query('SELECT * FROM affiliate_commissions ORDER BY id')->fetchAll(PDO::FETCH_ASSOC),
        ]);
        if ($before !== $after) {
            throw new RuntimeException('Read-only schema checker changed fixture row contents.');
        }
        if (count($sets) !== 3) {
            throw new RuntimeException('Expected three result sets from schema checker; got ' . count($sets));
        }
        return $sets;
    };
    $resultMap = static function (array $rows): array {
        $out = [];
        foreach ($rows as $row) {
            $out[(string)($row['check_name'] ?? $row['metric'] ?? '')] = $row['result'] ?? $row['row_count'] ?? null;
        }
        return $out;
    };
    $assert = static function (bool $condition, string $message): void {
        if (!$condition) {
            throw new RuntimeException($message);
        }
    };

    $baseline = $runCheck();
    $schemaResults = $resultMap($baseline[0]);
    $engine = $resultMap($baseline[1]);
    $integrity = $resultMap($baseline[2]);
    $assert(count($schemaResults) === 3, 'Expected three schema checks.');
    foreach ($schemaResults as $name => $result) {
        $assert($result === 'PASS', "Baseline schema check failed: {$name}={$result}");
    }
    $assert(($engine['withdrawal_and_commission_tables_innodb'] ?? null) === 'PASS', 'Baseline transaction engine check failed.');
    $assert((int)$integrity['legacy_null_request_keys'] === 2, 'Legacy NULL request keys with blank and NULL digests were not preserved.');
    $assert((int)$integrity['orphaned_legacy_request_digests'] === 0, 'Legacy NULL request keys must not carry a non-empty digest.');
    $assert((int)$integrity['malformed_keyed_request_identity'] === 0, 'Valid keyed identity was flagged.');
    $assert((int)$integrity['duplicate_non_null_request_keys'] === 0, 'Valid unique key was flagged duplicate.');
    $assert((int)$integrity['malformed_or_commission_bound_abandon_fences'] === 0, 'Valid abandon fence was flagged.');

    // Corrupt identity and fence fixtures must be reported without modifying them.
    $badKey = str_repeat('d', 64);
    $keyed->execute([$badKey, 'not-a-sha256-digest']);
    $misusedFenceKey = str_repeat('9', 64);
    $misusedFence = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (request_key, request_digest, amount, channel, account, status) VALUES (?, 'withdraw_abandon_fence_v1', 1, 'bank', 'misused-fence', 'pending_review')");
    $misusedFence->execute([$misusedFenceKey]);
    $nullDigestKey = str_repeat('5', 64);
    $nullDigest = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (request_key, request_digest, amount, channel, account, status) VALUES (?, NULL, 1, 'bank', 'null-digest', 'pending_review')");
    $nullDigest->execute([$nullDigestKey]);
    $orphanedLegacyDigest = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (request_key, request_digest, amount, channel, account, status) VALUES (NULL, ?, 1, 'bank', 'orphaned-legacy-digest', 'pending_review')");
    $orphanedLegacyDigest->execute([str_repeat('9', 64)]);
    $uppercaseKey = str_repeat('B', 64);
    $keyed->execute([$uppercaseKey, str_repeat('4', 64)]);
    $uppercaseDigestKey = str_repeat('8', 64);
    $keyed->execute([$uppercaseDigestKey, str_repeat('C', 64)]);
    $uppercaseMarkerKey = str_repeat('7', 64);
    $uppercaseMarker = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (request_key, request_digest, amount, channel, account, status) VALUES (?, 'WITHDRAW_ABANDON_FENCE_V1', 1, 'bank', 'uppercase-marker', 'pending_review')");
    $uppercaseMarker->execute([$uppercaseMarkerKey]);
    $uppercaseStatusKey = str_repeat('6', 64);
    $uppercaseStatus = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (request_key, request_digest, amount, channel, account, status, deleted_at) VALUES (?, 'withdraw_abandon_fence_v1', 0, '', '', 'ABANDONED_BEFORE_SUBMIT', UTC_TIMESTAMP())");
    $uppercaseStatus->execute([$uppercaseStatusKey]);
    $badFenceKey = str_repeat('e', 64);
    $fence->execute([$badFenceKey]);
    $badFenceId = (int)$pdo->lastInsertId();
    $pdo->exec("UPDATE affiliate_withdraw_requests SET deleted_at = NULL, amount = 1 WHERE id = {$badFenceId}");
    $badReasonFenceKey = str_repeat('3', 64);
    $fenceWithReason = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (request_key, request_digest, amount, channel, account, status, deleted_at, reject_reason) VALUES (?, 'withdraw_abandon_fence_v1', 0, '', '', 'abandoned_before_submit', UTC_TIMESTAMP(), 'unexpected rejection metadata')");
    $fenceWithReason->execute([$badReasonFenceKey]);
    $zeroProfileFenceKey = str_repeat('2', 64);
    $zeroProfileFence = $pdo->prepare("INSERT INTO affiliate_withdraw_requests (affiliate_profile_id, request_key, request_digest, amount, channel, account, status, deleted_at) VALUES (0, ?, 'withdraw_abandon_fence_v1', 0, '', '', 'abandoned_before_submit', UTC_TIMESTAMP())");
    $zeroProfileFence->execute([$zeroProfileFenceKey]);
    $boundFenceKey = str_repeat('f', 64);
    $fence->execute([$boundFenceKey]);
    $boundFenceId = (int)$pdo->lastInsertId();
    $bind = $pdo->prepare('INSERT INTO affiliate_commissions (withdraw_request_id) VALUES (?)');
    $bind->execute([$boundFenceId]);
    $corrupt = $runCheck();
    $corruptIntegrity = $resultMap($corrupt[2]);
    $assert((int)$corruptIntegrity['malformed_keyed_request_identity'] === 7, 'Malformed digest including NULL, uppercase key/digest/status, or an abandon marker on a financial request was not detected.');
    $assert((int)$corruptIntegrity['orphaned_legacy_request_digests'] === 1, 'A legacy NULL request key with a non-empty digest was not detected.');
    $assert((int)$corruptIntegrity['malformed_or_commission_bound_abandon_fences'] === 5, 'Malformed, zero-profile, rejection-reason-bearing, commission-bound, or noncanonical-status fences were not all detected.');

    // Duplicate identities and a missing unique index must fail the preflight.
    $pdo->exec('ALTER TABLE affiliate_withdraw_requests DROP INDEX idx_affiliate_withdraw_request_key');
    $duplicateKey = str_repeat('1', 64);
    $keyed->execute([$duplicateKey, str_repeat('2', 64)]);
    $keyed->execute([$duplicateKey, str_repeat('3', 64)]);
    $duplicates = $runCheck();
    $duplicateSchema = $resultMap($duplicates[0]);
    $duplicateIntegrity = $resultMap($duplicates[2]);
    $assert($duplicateSchema['unique_index_exactly_request_key'] === 'FAIL', 'Missing unique index was not rejected.');
    $assert((int)$duplicateIntegrity['duplicate_non_null_request_keys'] === 1, 'Duplicate request key was not counted.');

    // A non-transactional commission table must fail the InnoDB gate.
    $pdo->exec('ALTER TABLE affiliate_commissions ENGINE=MyISAM');
    $engine = $runCheck();
    $engineSchema = $resultMap($engine[1]);
    $assert($engineSchema['withdrawal_and_commission_tables_innodb'] === 'FAIL', 'Non-InnoDB commission table was not rejected.');

    // Schema metadata must fail closed when either identity column drifts.
    $pdo->exec('DELETE FROM affiliate_withdraw_requests');
    $pdo->exec('ALTER TABLE affiliate_withdraw_requests MODIFY request_key VARCHAR(63) NULL');
    $shortKey = $runCheck();
    $shortKeySchema = $resultMap($shortKey[0]);
    $assert($shortKeySchema['request_key_nullable_varchar_64'] === 'FAIL', 'Short request-key column was not rejected.');

    $pdo->exec('ALTER TABLE affiliate_withdraw_requests MODIFY request_key VARCHAR(64) NOT NULL');
    $nonNullableKey = $runCheck();
    $nonNullableSchema = $resultMap($nonNullableKey[0]);
    $assert($nonNullableSchema['request_key_nullable_varchar_64'] === 'FAIL', 'Non-nullable request-key column was not rejected.');

    $pdo->exec("ALTER TABLE affiliate_withdraw_requests MODIFY request_digest VARCHAR(63) NOT NULL DEFAULT ''");
    $shortDigest = $runCheck();
    $shortDigestSchema = $resultMap($shortDigest[0]);
    $assert($shortDigestSchema['request_digest_nullable_varchar_64'] === 'FAIL', 'Short request-digest column was not rejected.');

    $pdo->exec("ALTER TABLE affiliate_withdraw_requests MODIFY request_digest VARCHAR(64) NOT NULL DEFAULT ''");
    $nonNullableDigest = $runCheck();
    $nonNullableDigestSchema = $resultMap($nonNullableDigest[0]);
    $assert($nonNullableDigestSchema['request_digest_nullable_varchar_64'] === 'FAIL', 'Non-nullable request-digest column was not rejected.');

    echo "PASS MariaDB withdrawal schema checker: legacy/keyed identity, case-sensitive hashes, malformed fences, duplicate keys, index/engine/column drift, and full-row read-only invariance.\n";
} finally {
    $pdo->exec("DROP DATABASE IF EXISTS `{$schema}`");
}
