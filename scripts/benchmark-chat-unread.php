<?php
declare(strict_types=1);

require_once __DIR__ . '/../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-query-plan.php';
require_once __DIR__ . '/../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-cache.php';

function productionUnreadCacheSchema(): array {
    $root = dirname(__DIR__) . '/third_party/live-helper-chat/lhc_web';
    $definitions = array();
    foreach (array('cli/lib/install.php', 'lib/core/lhcore/lhupdate.php') as $relativePath) {
        $source = file_get_contents($root . '/' . $relativePath);
        if (!is_string($source)
            || !preg_match('/CREATE TABLE IF NOT EXISTS `lh_koshop_unread_cache`[\\s\\S]*?;/m', $source, $ddlMatch)
            || !preg_match('/INSERT IGNORE INTO `lh_koshop_unread_cache` (`id`) VALUES \\(1\\);/m', $source, $seedMatch)) {
            throw new RuntimeException('Could not extract unread cache schema from ' . $relativePath);
        }
        $definitions[] = array(
            'ddl' => trim($ddlMatch[0]),
            'seed' => trim($seedMatch[0]),
        );
    }
    $normalize = static fn(string $sql): string => preg_replace('/\\s+/', ' ', trim($sql));
    if ($normalize($definitions[0]['ddl']) !== $normalize($definitions[1]['ddl'])
        || $normalize($definitions[0]['seed']) !== $normalize($definitions[1]['seed'])) {
        throw new RuntimeException('Fresh-install and DB_VERSION 356 unread cache schemas differ');
    }
    return $definitions[0];
}

function benchmarkPdo(): PDO {
    $dsn = (string)getenv('KOSHOP_BENCH_DSN');
    if ($dsn === '') throw new RuntimeException('KOSHOP_BENCH_DSN is required.');
    return new PDO($dsn, (string)getenv('KOSHOP_BENCH_USER'), (string)getenv('KOSHOP_BENCH_PASSWORD'), array(
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ));
}

function insertBenchmarkRows(PDO $pdo, array $rows): void {
    if (!$rows) return;
    $tuple = '(' . implode(',', array_fill(0, 8, '?')) . ')';
    $sql = 'INSERT INTO lh_msg (id, msg, meta_msg, time, chat_id, user_id, name_support, del_st) VALUES '
        . implode(',', array_fill(0, count($rows), $tuple));
    $params = array();
    foreach ($rows as $row) foreach ($row as $value) $params[] = $value;
    $statement = $pdo->prepare($sql);
    $statement->execute($params);
}

function insertBenchmarkChatRows(PDO $pdo, array $rows): void {
    if (!$rows) return;
    $tuple = '(?,?,?)';
    $sql = 'INSERT INTO lh_chat (id, user_status, chat_variables) VALUES '
        . implode(',', array_fill(0, count($rows), $tuple));
    $params = array();
    foreach ($rows as $row) foreach ($row as $value) $params[] = $value;
    $statement = $pdo->prepare($sql);
    $statement->execute($params);
}

// Keep the benchmark query aligned with the deployed LHC schema.
// Use only persisted fields from the checked-in LHC schema.
function buildSingleQueryUnreadSql(bool $perChat = false): string {
    return koshopBuildUnreadAggregateSql($perChat, true);
}

function benchmarkUnreadMarkers(array $chats): array {
    $markers = array();
    foreach ($chats as $chat) {
        $variables = json_decode((string)$chat['chat_variables'], true);
        if (!is_array($variables)) $variables = array();
        $markers[] = array(
            'chat_id' => (int)$chat['id'],
            'has_read_message_id' => array_key_exists('koshop_seller_read_message_id', $variables),
            'read_message_id' => (int)($variables['koshop_seller_read_message_id'] ?? 0),
            'has_read_at' => array_key_exists('koshop_seller_read_at', $variables),
            'read_at' => (int)($variables['koshop_seller_read_at'] ?? 0),
            'user_status' => (int)$chat['user_status'],
        );
    }
    return $markers;
}

$mode = (string)($argv[1] ?? 'worker');
$pdo = benchmarkPdo();

if ($mode === 'seed') {
    $chatCount = max(1000, min(200000, (int)($argv[2] ?? 10000)));
    $pdo->exec('DROP TABLE IF EXISTS lh_koshop_unread_cache');
    $pdo->exec('DROP TABLE IF EXISTS lh_chat');
    $pdo->exec('DROP TABLE IF EXISTS lh_msg');
    $pdo->exec('CREATE TABLE lh_msg (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        msg LONGTEXT NOT NULL,
        meta_msg LONGTEXT NOT NULL,
        time INT NOT NULL,
        chat_id INT NOT NULL DEFAULT 0,
        user_id INT NOT NULL DEFAULT 0,
        name_support VARCHAR(100) NOT NULL,
        del_st TINYINT(1) UNSIGNED NOT NULL DEFAULT 0,
        PRIMARY KEY (id),
        KEY chat_id_id (chat_id, id),
        KEY user_id (user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');

    $pdo->exec('CREATE TABLE lh_chat (
        id INT UNSIGNED NOT NULL,
        user_status TINYINT(1) NOT NULL DEFAULT 1,
        chat_variables LONGTEXT NOT NULL,
        PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
    $cacheSchema = productionUnreadCacheSchema();
    $pdo->exec($cacheSchema['ddl']);
    $pdo->exec($cacheSchema['seed']);

    for ($batchStart = 1; $batchStart <= $chatCount; $batchStart += 500) {
        $rows = array();
        $chatRows = array();
        $batchEnd = min($chatCount, $batchStart + 499);
        for ($chatId = $batchStart; $chatId <= $batchEnd; $chatId++) {
            for ($offset = 0; $offset < 4; $offset++) {
                $messageId = (($chatId - 1) * 4) + $offset + 1;
                $userId = ($offset % 2) === 0 ? 0 : 1;
                $rows[] = array($messageId, '', '', 1700000000 + $messageId, $chatId, $userId, '', 0);
            }
            $chatRows[] = array(
                $chatId,
                1,
                json_encode(array('koshop_seller_read_message_id' => (($chatId - 1) * 4) + 2), JSON_THROW_ON_ERROR)
            );
        }
        $pdo->beginTransaction();
        insertBenchmarkRows($pdo, $rows);
        insertBenchmarkChatRows($pdo, $chatRows);
        $pdo->commit();
    }

    // Keep the original LHC indexes and add the candidate index to the same
    // table. Both forced-index variants therefore read identical rows/pages.
    $pdo->exec('ALTER TABLE lh_msg ADD INDEX chat_user_id_id (chat_id, user_id, id)');
    $pdo->query('ANALYZE TABLE lh_msg')->fetchAll();
    echo json_encode(array('seeded_chats' => $chatCount, 'seeded_messages' => $chatCount * 4), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'verify-cursors') {
    // Temporary tables shadow the synthetic benchmark tables only on this
    // connection. The independently specified per-chat expectations catch
    // offsetting overcounts and undercounts that a total alone would miss.
    $pdo->exec('CREATE TEMPORARY TABLE lh_chat (
        id INT UNSIGNED NOT NULL,
        user_status TINYINT(1) NOT NULL DEFAULT 1,
        chat_variables LONGTEXT NOT NULL,
        PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
    $pdo->exec('CREATE TEMPORARY TABLE lh_msg (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        msg LONGTEXT NOT NULL,
        meta_msg LONGTEXT NOT NULL,
        time INT NOT NULL,
        chat_id INT NOT NULL DEFAULT 0,
        user_id INT NOT NULL DEFAULT 0,
        name_support VARCHAR(100) NOT NULL,
        del_st TINYINT(1) UNSIGNED NOT NULL DEFAULT 0,
        PRIMARY KEY (id),
        KEY chat_id_id (chat_id, id),
        KEY user_id (user_id),
        KEY chat_user_id_id (chat_id, user_id, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
    $idKey = 'koshop_seller_read_message_id';
    $atKey = 'koshop_seller_read_at';
    $encode = static fn(array $v): string => json_encode($v, JSON_THROW_ON_ERROR);
    // Keep SQL cursor casts aligned with PHP's (int) conversion for valid JSON values.
    $castFixtures = array('true', 'false', '[1]', '[]', '{"x":1}', '{}', '"true"', 'null', '"54tail"', '-3.7');
    $setCursorJson = $pdo->prepare('SET @koshop_cursor_fixture = ?');
    foreach ($castFixtures as $jsonValue) {
        $setCursorJson->execute(array($jsonValue));
        $castSql = $pdo->query('SELECT ' . koshopJsonIntegerExpression('@koshop_cursor_fixture'))->fetchColumn();
        $castPhp = (int)json_decode($jsonValue, true);
        if ((int)$castSql !== $castPhp) {
            throw new RuntimeException('JSON cursor cast mismatch for ' . $jsonValue . ': SQL=' . var_export($castSql, true) . ', PHP=' . $castPhp);
        }
    }
    // Each chat receives buyer(10), seller(20), buyer(30), seller(40).
    // IDs are based on the chat ID, so each fixture specifies its own cursor.
    $cases = array(
        array('message id', 1, $encode(array($idKey => 2)), 1),
        array('timestamp', 1, $encode(array($atKey => 10)), 1),
        array('queued', 0, '{}', 2),
        array('active, no cursor', 1, '{}', 0),
        array('negative message id', 1, $encode(array($idKey => -1)), 2),
        array('negative timestamp', 1, $encode(array($atKey => -1)), 2),
        array('null timestamp present', 1, $encode(array($atKey => null)), 2),
        array('invalid stored json', 1, '{bad', 0),
        array('numeric string id', 1, $encode(array($idKey => '34')), 1),
        array('zero id present', 1, $encode(array($idKey => 0, $atKey => 40)), 2),
    );
    $chatRows = array();
    $rows = array();
    $expected = array();
    foreach ($cases as $index => [$label, $status, $variables, $unread]) {
        $id = $index + 1;
        $chatRows[] = array($id, $status, $variables);
        $expected[$id] = $unread;
        for ($offset = 0; $offset < 4; $offset++) {
            $rows[] = array(($id - 1) * 4 + $offset + 1, '', '', ($offset + 1) * 10, $id, $offset % 2, '', 0);
        }
    }
    insertBenchmarkChatRows($pdo, $chatRows);
    insertBenchmarkRows($pdo, $rows);
    $chats = $pdo->query('SELECT id, user_status, chat_variables FROM lh_chat ORDER BY id')->fetchAll();
    $plan = koshopBuildUnreadQueryPlan(benchmarkUnreadMarkers($chats));
    $reference = $pdo->prepare('SELECT chat_id, COUNT(*) AS unread_count FROM lh_msg WHERE (' . $plan['where'] . ') GROUP BY chat_id');
    $reference->execute($plan['params']);
    $phpCounts = $reference->fetchAll(PDO::FETCH_KEY_PAIR);
    $candidate = $pdo->prepare(buildSingleQueryUnreadSql(true));
    $candidate->execute(array(count($cases)));
    $sqlCounts = $candidate->fetchAll(PDO::FETCH_KEY_PAIR);
    foreach ($expected as $id => $count) {
        $phpCount = (int)($phpCounts[$id] ?? 0);
        $sqlCount = (int)($sqlCounts[$id] ?? 0);
        if ($phpCount !== $count || $sqlCount !== $count) {
            throw new RuntimeException('Cursor fixture ' . $cases[$id - 1][0] . ': expected=' . $count . ', PHP=' . $phpCount . ', SQL=' . $sqlCount);
        }
    }
    echo json_encode(array('cursor_fixtures_passed' => count($cases), 'expected_unread' => array_sum($expected)), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'reset-cache') {
    $pdo->exec('UPDATE lh_koshop_unread_cache SET unread_count = 0, refreshed_at = 0, refresh_count = 0, generation = 0 WHERE id = 1');
    echo json_encode(array('cache_reset' => true), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'verify-cache') {
    $initialStats = array();
    $initial = koshopGetCachedUnreadTotal($pdo, null, 3, $initialStats);
    $expectedInitial = (int)$pdo->query('SELECT COUNT(*) FROM lh_chat')->fetchColumn();
    if ($initial !== $expectedInitial) throw new RuntimeException('Initial cache count mismatch: ' . var_export($initial, true));

    // A newly arrived buyer message must be reflected after explicit invalidation.
    $insert = $pdo->prepare('INSERT INTO lh_msg (msg, meta_msg, time, chat_id, user_id, name_support, del_st) VALUES (?, ?, ?, ?, ?, ?, ?)');
    $insert->execute(array('cache regression message', '', time(), 1, 0, '', 0));
    $newMessageId = (int)$pdo->lastInsertId();
    if (!koshopInvalidateUnreadTotalCache($pdo)) throw new RuntimeException('Unread cache invalidation failed after message insert');
    $afterMessage = koshopGetCachedUnreadTotal($pdo);
    if ($afterMessage !== $initial + 1) throw new RuntimeException('Unread count did not increase after new buyer message');

    // Advancing the seller read cursor must immediately invalidate the shared count.
    $updateChat = $pdo->prepare('UPDATE lh_chat SET chat_variables = ? WHERE id = 1');
    $updateChat->execute(array(json_encode(array('koshop_seller_read_message_id' => $newMessageId), JSON_THROW_ON_ERROR)));
    if (!koshopInvalidateUnreadTotalCache($pdo)) throw new RuntimeException('Unread cache invalidation failed after read cursor update');
    $afterRead = koshopGetCachedUnreadTotal($pdo);
    if ($afterRead !== $initial - 1) throw new RuntimeException('Unread count did not decrease after seller read cursor advanced');

    // Expired TTL must force a new shared aggregate refresh.
    $pdo->exec('UPDATE lh_koshop_unread_cache SET refreshed_at = ' . (time() - 3) . ' WHERE id = 1');
    $beforeExpiryRefresh = (int)$pdo->query('SELECT refresh_count FROM lh_koshop_unread_cache WHERE id = 1')->fetchColumn();
    $afterExpiry = koshopGetCachedUnreadTotal($pdo);
    $afterExpiryRefresh = (int)$pdo->query('SELECT refresh_count FROM lh_koshop_unread_cache WHERE id = 1')->fetchColumn();
    if ($afterExpiry !== $initial - 1 || $afterExpiryRefresh !== $beforeExpiryRefresh + 1) {
        throw new RuntimeException('Expired cache did not refresh exactly once');
    }

    // A second application instance holding the named lock may serve a bounded
    // stale value instead of starting a thundering-herd fallback scan.
    $pdo->exec('UPDATE lh_koshop_unread_cache SET refreshed_at = ' . (time() - 3) . ' WHERE id = 1');
    $lockDb = benchmarkPdo();
    $lock = $lockDb->query("SELECT GET_LOCK('koshop_unread_count_refresh', 0)");
    if ((int)$lock->fetchColumn() !== 1) throw new RuntimeException('Could not acquire test unread cache lock');
    try {
        $staleStats = array();
        $stale = koshopGetCachedUnreadTotal($pdo, null, 0, $staleStats);
        if ($stale !== $initial - 1 || empty($staleStats['stale_fallback'])) {
            throw new RuntimeException('Cache lock timeout did not use bounded stale fallback');
        }
    } finally {
        $lockDb->query("SELECT RELEASE_LOCK('koshop_unread_count_refresh')")->fetchColumn();
    }

    // A database that has not applied DB_VERSION 356 must keep using the legacy scan.
    $pdo->exec('DROP TABLE lh_koshop_unread_cache');
    if (koshopGetCachedUnreadTotal($pdo) !== null) throw new RuntimeException('Missing cache table must return null for legacy fallback');
    echo json_encode(array('cache_invalidation_after_message' => true, 'cache_invalidation_after_read' => true, 'ttl_expiry_refresh' => true, 'lock_stale_fallback' => true, 'missing_table_fallback' => true), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'mix-cursors') {
    // Exercise the message-ID, legacy timestamp and queued-chat fallbacks.
    $pdo->exec("UPDATE lh_chat
        SET user_status = CASE WHEN MOD(id, 4) = 3 THEN 0 ELSE 1 END,
            chat_variables = CASE
                WHEN MOD(id, 20) = 1 THEN JSON_OBJECT('koshop_seller_read_at', 1700000000 + (((id - 1) * 4) + 2))
                WHEN MOD(id, 4) = 1 THEN JSON_OBJECT('koshop_seller_read_message_id', ((id - 1) * 4) + 2)
                WHEN MOD(id, 4) = 2 THEN JSON_OBJECT('koshop_seller_read_at', 1700000000 + (((id - 1) * 4) + 2))
                ELSE JSON_OBJECT()
            END");
    $pdo->exec('UPDATE lh_koshop_unread_cache SET unread_count = 0, refreshed_at = 0, refresh_count = 0, generation = generation + 1 WHERE id = 1');
    echo json_encode(array('mixed_cursor_chats' => (int)$pdo->query('SELECT COUNT(*) FROM lh_chat')->fetchColumn()), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'full-worker') {
    $chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
    $targetChats = max(1000, min($chatCount, (int)(getenv('KOSHOP_BENCH_FULL_CHATS') ?: $chatCount)));
    $worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
    $iterations = max(1, min(5, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 1)));
    $samples = array();

    for ($iteration = 0; $iteration < $iterations; $iteration++) {
        $beforeId = null;
        $scanned = 0;
        $unreadCount = 0;
        $batches = 0;
        $chatQueries = 0;
        $messageQueries = 0;
        $databaseMs = 0.0;
        $decodeMs = 0.0;
        $started = hrtime(true);

        do {
            $chatSql = 'SELECT id, user_status, chat_variables FROM lh_chat WHERE id <= ?';
            $chatParams = array($targetChats);
            if ($beforeId !== null) {
                $chatSql .= ' AND id < ?';
                $chatParams[] = $beforeId;
            }
            $chatSql .= ' ORDER BY id DESC LIMIT 500';

            $queryStarted = hrtime(true);
            $chatStatement = $pdo->prepare($chatSql);
            $chatStatement->execute($chatParams);
            $chats = $chatStatement->fetchAll();
            $databaseMs += (hrtime(true) - $queryStarted) / 1000000;
            $chatQueries++;

            if (!$chats) break;

            $decodeStarted = hrtime(true);
            $markers = benchmarkUnreadMarkers($chats);
            $plan = koshopBuildUnreadQueryPlan($markers);
            $decodeMs += (hrtime(true) - $decodeStarted) / 1000000;

            if ($plan['where'] !== '') {
                $messageSql = 'SELECT chat_id, COUNT(*) AS unread_count FROM lh_msg FORCE INDEX (chat_user_id_id) WHERE (' . $plan['where'] . ') GROUP BY chat_id';
                $queryStarted = hrtime(true);
                $messageStatement = $pdo->prepare($messageSql);
                $messageStatement->execute($plan['params']);
                $counts = $messageStatement->fetchAll();
                $databaseMs += (hrtime(true) - $queryStarted) / 1000000;
                $messageQueries++;
                $unreadCount += array_sum(array_map(static fn($row) => (int)$row['unread_count'], $counts));
            }

            $scanned += count($chats);
            $oldest = end($chats);
            $beforeId = (int)$oldest['id'];
            $batches++;
        } while (count($chats) === 500);

        $elapsedMs = (hrtime(true) - $started) / 1000000;
        if ($scanned !== $targetChats || $unreadCount !== $targetChats) {
            throw new RuntimeException('Full unread scan mismatch: scanned=' . $scanned . ', unread=' . $unreadCount . ', expected=' . $targetChats . ', batches=' . $batches . ', chat_queries=' . $chatQueries . ', message_queries=' . $messageQueries);
        }

        $samples[] = array(
            'elapsed_ms' => round($elapsedMs, 3),
            'database_ms' => round($databaseMs, 3),
            'decode_ms' => round($decodeMs, 3),
            'php_overhead_ms' => round(max(0, $elapsedMs - $databaseMs - $decodeMs), 3),
            'batches' => $batches,
            'chats_scanned' => $scanned,
            'unread_count' => $unreadCount,
            'chat_queries' => $chatQueries,
            'message_queries' => $messageQueries,
            'total_queries' => $chatQueries + $messageQueries,
        );
    }

    echo json_encode(array(
        'worker' => $worker,
        'dataset_chats' => $chatCount,
        'scanned_chats' => $targetChats,
        'iterations' => $iterations,
        'batch_size' => 500,
        'samples' => $samples,
        'scope' => 'Full PHP unread-action query loop simulation; includes chat keyset pagination, chat_variables JSON decoding, and every batched unread SQL query; excludes HTTP/BFF and LHC ORM overhead.',
    ), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'single-worker') {
    $chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
    $targetChats = max(1000, min($chatCount, (int)(getenv('KOSHOP_BENCH_FULL_CHATS') ?: $chatCount)));
    $worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
    $iterations = max(1, min(5, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 1)));

    $sql = buildSingleQueryUnreadSql();

    $explain = $pdo->prepare('EXPLAIN ' . $sql);
    $explain->execute(array($targetChats));
    $queryPlan = array_map(static function ($row) {
        return array(
            'table' => $row['table'] ?? null,
            'access_type' => $row['type'] ?? null,
            'key' => $row['key'] ?? null,
            'estimated_rows' => isset($row['rows']) ? (int)$row['rows'] : null,
            'extra' => $row['Extra'] ?? null,
        );
    }, $explain->fetchAll());

    $statement = $pdo->prepare($sql);
    $samples = array();
    for ($iteration = 0; $iteration < $iterations; $iteration++) {
        $started = hrtime(true);
        $statement->execute(array($targetChats));
        $unreadCount = (int)$statement->fetchColumn();
        $elapsedMs = (hrtime(true) - $started) / 1000000;
        if ($unreadCount !== $targetChats) {
            throw new RuntimeException('Single-query unread mismatch: unread=' . $unreadCount . ', expected=' . $targetChats);
        }
        $samples[] = array(
            'elapsed_ms' => round($elapsedMs, 3),
            'database_ms' => round($elapsedMs, 3),
            'decode_ms' => 0.0,
            'php_overhead_ms' => 0.0,
            'batches' => 1,
            'chats_scanned' => $targetChats,
            'unread_count' => $unreadCount,
            'chat_queries' => 0,
            'message_queries' => 1,
            'total_queries' => 1,
        );
    }

    echo json_encode(array(
        'worker' => $worker,
        'dataset_chats' => $chatCount,
        'scanned_chats' => $targetChats,
        'iterations' => $iterations,
        'query_plan' => $queryPlan,
        'samples' => $samples,
        'scope' => 'Single set-based SQL unread aggregation with message-ID, timestamp and queued-chat fallbacks; uses the actual LHC lh_chat schema, excludes HTTP/BFF and LHC ORM overhead.'
    ), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'cached-single-worker') {
    $chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
    $targetChats = max(1000, min($chatCount, (int)(getenv('KOSHOP_BENCH_FULL_CHATS') ?: $chatCount)));
    $worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
    $iterations = max(1, min(5, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 1)));
    $samples = array();

    for ($iteration = 0; $iteration < $iterations; $iteration++) {
        $started = hrtime(true);
        $stats = array();
        $unreadCount = koshopGetCachedUnreadTotal($pdo, null, 3, $stats);
        if ($unreadCount === null) throw new RuntimeException('Production unread cache helper returned null');
        if ($unreadCount !== $targetChats) {
            throw new RuntimeException('Cached unread count mismatch: unread=' . $unreadCount . ', expected=' . $targetChats);
        }
        $refreshCount = (int)$pdo->query('SELECT refresh_count FROM lh_koshop_unread_cache WHERE id = 1')->fetchColumn();
        $unreadQueries = !empty($stats['refreshed']) ? 1 : 0;
        $cacheQueries = max(0, (int)$stats['query_count'] - $unreadQueries) + 1;
        $elapsedMs = (hrtime(true) - $started) / 1000000;
        $samples[] = array(
            'elapsed_ms' => round($elapsedMs, 3),
            'database_ms' => round($elapsedMs, 3),
            'decode_ms' => 0.0,
            'php_overhead_ms' => 0.0,
            'batches' => 1,
            'chats_scanned' => $targetChats,
            'unread_count' => $unreadCount,
            'chat_queries' => 0,
            'message_queries' => $unreadQueries,
            'unread_queries' => $unreadQueries,
            'cache_queries' => $cacheQueries,
            'cache_hit' => (bool)$stats['cache_hit'],
            'cache_refresh_count' => $refreshCount,
            'total_queries' => $cacheQueries + $unreadQueries,
        );
    }

    echo json_encode(array(
        'worker' => $worker,
        'dataset_chats' => $chatCount,
        'scanned_chats' => $targetChats,
        'iterations' => $iterations,
        'samples' => $samples,
        'scope' => 'Production koshopGetCachedUnreadTotal helper with a two-second TTL and MySQL named-lock single-flight; excludes HTTP/BFF and LHC ORM overhead.'
    ), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode !== 'worker') throw new RuntimeException('Mode must be seed, verify-cursors, reset-cache, verify-cache, mix-cursors, worker, full-worker, single-worker, or cached-single-worker.');

$chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
$worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
$iterations = max(1, min(100, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 10)));
$warmupIterations = 3;
$batchSize = 500;
$results = array();
$variants = array(
    'standard' => 'lh_msg FORCE INDEX (chat_id_id)',
    'optimized' => 'lh_msg FORCE INDEX (chat_user_id_id)',
    'automatic' => 'lh_msg',
);
foreach ($variants as $name => $_table) {
    $results[$name] = array('samples_ms' => array(), 'rows_checked' => 0, 'unread_checked' => 0, 'query_plan' => array());
}

for ($iteration = 0; $iteration < $iterations + $warmupIterations; $iteration++) {
    $startChat = (($worker * ($iterations + $warmupIterations) + $iteration) * $batchSize) % ($chatCount - $batchSize + 1) + 1;
    $markers = array();
    for ($chatId = $startChat; $chatId < $startChat + $batchSize; $chatId++) {
        // Each chat has buyer/seller/buyer/seller messages; the cursor sits
        // after the first buyer message, leaving exactly one unread buyer message.
        $markers[] = array(
            'chat_id' => $chatId,
            'has_read_message_id' => true,
            'read_message_id' => (($chatId - 1) * 4) + 2,
            'user_status' => 1,
        );
    }
    $plan = koshopBuildUnreadQueryPlan($markers);
    $variantNames = array_keys($variants);
    $shift = $iteration % count($variantNames);
    $variantOrder = array_merge(array_slice($variantNames, $shift), array_slice($variantNames, 0, $shift));
    foreach ($variantOrder as $variant) {
        $tableClause = $variants[$variant];
        $query = 'SELECT chat_id, COUNT(*) AS unread_count FROM ' . $tableClause . ' WHERE (' . $plan['where'] . ') GROUP BY chat_id';
        $statement = $pdo->prepare($query);
        if ($iteration === 0) {
            $explain = $pdo->prepare('EXPLAIN ' . $query);
            $explain->execute($plan['params']);
            $results[$variant]['query_plan'] = array_map(static function ($row) {
                return array(
                    'table' => $row['table'] ?? null,
                    'access_type' => $row['type'] ?? null,
                    'key' => $row['key'] ?? null,
                    'key_length' => $row['key_len'] ?? null,
                    'ref' => $row['ref'] ?? null,
                    'estimated_rows' => isset($row['rows']) ? (int)$row['rows'] : null,
                    'extra' => $row['Extra'] ?? null,
                );
            }, $explain->fetchAll());
        }
        $started = hrtime(true);
        $statement->execute($plan['params']);
        $rows = $statement->fetchAll();
        $elapsedMs = (hrtime(true) - $started) / 1000000;
        $unread = array_sum(array_map(static fn($row) => (int)$row['unread_count'], $rows));
        if (count($rows) !== $batchSize || $unread !== $batchSize) {
            throw new RuntimeException($variant . ' unread query mismatch: rows=' . count($rows) . ', unread=' . $unread);
        }
        if ($iteration >= $warmupIterations) {
            $results[$variant]['samples_ms'][] = round($elapsedMs, 3);
            $results[$variant]['rows_checked'] += count($rows);
            $results[$variant]['unread_checked'] += $unread;
        }
    }
}

echo json_encode(array('worker' => $worker, 'results' => $results), JSON_THROW_ON_ERROR) . PHP_EOL;
)"))->fetchColumn();
        $castPhp = (int)json_decode($jsonValue, true);
        if ((int)$castSql !== $castPhp) {
            throw new RuntimeException('JSON cursor cast mismatch for ' . $jsonValue . ': SQL=' . var_export($castSql, true) . ', PHP=' . $castPhp);
        }
    }
    // Each chat receives buyer(10), seller(20), buyer(30), seller(40).
    // IDs are based on the chat ID, so each fixture specifies its own cursor.
    $cases = array(
        array('message id', 1, $encode(array($idKey => 2)), 1),
        array('timestamp', 1, $encode(array($atKey => 10)), 1),
        array('queued', 0, '{}', 2),
        array('active, no cursor', 1, '{}', 0),
        array('negative message id', 1, $encode(array($idKey => -1)), 2),
        array('negative timestamp', 1, $encode(array($atKey => -1)), 2),
        array('null timestamp present', 1, $encode(array($atKey => null)), 2),
        array('invalid stored json', 1, '{bad', 0),
        array('numeric string id', 1, $encode(array($idKey => '34')), 1),
        array('zero id present', 1, $encode(array($idKey => 0, $atKey => 40)), 2),
    );
    $chatRows = array();
    $rows = array();
    $expected = array();
    foreach ($cases as $index => [$label, $status, $variables, $unread]) {
        $id = $index + 1;
        $chatRows[] = array($id, $status, $variables);
        $expected[$id] = $unread;
        for ($offset = 0; $offset < 4; $offset++) {
            $rows[] = array(($id - 1) * 4 + $offset + 1, '', '', ($offset + 1) * 10, $id, $offset % 2, '', 0);
        }
    }
    insertBenchmarkChatRows($pdo, $chatRows);
    insertBenchmarkRows($pdo, $rows);
    $chats = $pdo->query('SELECT id, user_status, chat_variables FROM lh_chat ORDER BY id')->fetchAll();
    $plan = koshopBuildUnreadQueryPlan(benchmarkUnreadMarkers($chats));
    $reference = $pdo->prepare('SELECT chat_id, COUNT(*) AS unread_count FROM lh_msg WHERE (' . $plan['where'] . ') GROUP BY chat_id');
    $reference->execute($plan['params']);
    $phpCounts = $reference->fetchAll(PDO::FETCH_KEY_PAIR);
    $candidate = $pdo->prepare(buildSingleQueryUnreadSql(true));
    $candidate->execute(array(count($cases)));
    $sqlCounts = $candidate->fetchAll(PDO::FETCH_KEY_PAIR);
    foreach ($expected as $id => $count) {
        $phpCount = (int)($phpCounts[$id] ?? 0);
        $sqlCount = (int)($sqlCounts[$id] ?? 0);
        if ($phpCount !== $count || $sqlCount !== $count) {
            throw new RuntimeException('Cursor fixture ' . $cases[$id - 1][0] . ': expected=' . $count . ', PHP=' . $phpCount . ', SQL=' . $sqlCount);
        }
    }
    echo json_encode(array('cursor_fixtures_passed' => count($cases), 'expected_unread' => array_sum($expected)), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'reset-cache') {
    $pdo->exec('UPDATE lh_koshop_unread_cache SET unread_count = 0, refreshed_at = 0, refresh_count = 0, generation = 0 WHERE id = 1');
    echo json_encode(array('cache_reset' => true), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'verify-cache') {
    $initialStats = array();
    $initial = koshopGetCachedUnreadTotal($pdo, null, 3, $initialStats);
    $expectedInitial = (int)$pdo->query('SELECT COUNT(*) FROM lh_chat')->fetchColumn();
    if ($initial !== $expectedInitial) throw new RuntimeException('Initial cache count mismatch: ' . var_export($initial, true));

    // A newly arrived buyer message must be reflected after explicit invalidation.
    $insert = $pdo->prepare('INSERT INTO lh_msg (msg, meta_msg, time, chat_id, user_id, name_support, del_st) VALUES (?, ?, ?, ?, ?, ?, ?)');
    $insert->execute(array('cache regression message', '', time(), 1, 0, '', 0));
    $newMessageId = (int)$pdo->lastInsertId();
    if (!koshopInvalidateUnreadTotalCache($pdo)) throw new RuntimeException('Unread cache invalidation failed after message insert');
    $afterMessage = koshopGetCachedUnreadTotal($pdo);
    if ($afterMessage !== $initial + 1) throw new RuntimeException('Unread count did not increase after new buyer message');

    // Advancing the seller read cursor must immediately invalidate the shared count.
    $updateChat = $pdo->prepare('UPDATE lh_chat SET chat_variables = ? WHERE id = 1');
    $updateChat->execute(array(json_encode(array('koshop_seller_read_message_id' => $newMessageId), JSON_THROW_ON_ERROR)));
    if (!koshopInvalidateUnreadTotalCache($pdo)) throw new RuntimeException('Unread cache invalidation failed after read cursor update');
    $afterRead = koshopGetCachedUnreadTotal($pdo);
    if ($afterRead !== $initial - 1) throw new RuntimeException('Unread count did not decrease after seller read cursor advanced');

    // Expired TTL must force a new shared aggregate refresh.
    $pdo->exec('UPDATE lh_koshop_unread_cache SET refreshed_at = ' . (time() - 3) . ' WHERE id = 1');
    $beforeExpiryRefresh = (int)$pdo->query('SELECT refresh_count FROM lh_koshop_unread_cache WHERE id = 1')->fetchColumn();
    $afterExpiry = koshopGetCachedUnreadTotal($pdo);
    $afterExpiryRefresh = (int)$pdo->query('SELECT refresh_count FROM lh_koshop_unread_cache WHERE id = 1')->fetchColumn();
    if ($afterExpiry !== $initial - 1 || $afterExpiryRefresh !== $beforeExpiryRefresh + 1) {
        throw new RuntimeException('Expired cache did not refresh exactly once');
    }

    // A second application instance holding the named lock may serve a bounded
    // stale value instead of starting a thundering-herd fallback scan.
    $pdo->exec('UPDATE lh_koshop_unread_cache SET refreshed_at = ' . (time() - 3) . ' WHERE id = 1');
    $lockDb = benchmarkPdo();
    $lock = $lockDb->query("SELECT GET_LOCK('koshop_unread_count_refresh', 0)");
    if ((int)$lock->fetchColumn() !== 1) throw new RuntimeException('Could not acquire test unread cache lock');
    try {
        $staleStats = array();
        $stale = koshopGetCachedUnreadTotal($pdo, null, 0, $staleStats);
        if ($stale !== $initial - 1 || empty($staleStats['stale_fallback'])) {
            throw new RuntimeException('Cache lock timeout did not use bounded stale fallback');
        }
    } finally {
        $lockDb->query("SELECT RELEASE_LOCK('koshop_unread_count_refresh')")->fetchColumn();
    }

    // A database that has not applied DB_VERSION 356 must keep using the legacy scan.
    $pdo->exec('DROP TABLE lh_koshop_unread_cache');
    if (koshopGetCachedUnreadTotal($pdo) !== null) throw new RuntimeException('Missing cache table must return null for legacy fallback');
    echo json_encode(array('cache_invalidation_after_message' => true, 'cache_invalidation_after_read' => true, 'ttl_expiry_refresh' => true, 'lock_stale_fallback' => true, 'missing_table_fallback' => true), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'mix-cursors') {
    // Exercise the message-ID, legacy timestamp and queued-chat fallbacks.
    $pdo->exec("UPDATE lh_chat
        SET user_status = CASE WHEN MOD(id, 4) = 3 THEN 0 ELSE 1 END,
            chat_variables = CASE
                WHEN MOD(id, 20) = 1 THEN JSON_OBJECT('koshop_seller_read_at', 1700000000 + (((id - 1) * 4) + 2))
                WHEN MOD(id, 4) = 1 THEN JSON_OBJECT('koshop_seller_read_message_id', ((id - 1) * 4) + 2)
                WHEN MOD(id, 4) = 2 THEN JSON_OBJECT('koshop_seller_read_at', 1700000000 + (((id - 1) * 4) + 2))
                ELSE JSON_OBJECT()
            END");
    $pdo->exec('UPDATE lh_koshop_unread_cache SET unread_count = 0, refreshed_at = 0, refresh_count = 0, generation = generation + 1 WHERE id = 1');
    echo json_encode(array('mixed_cursor_chats' => (int)$pdo->query('SELECT COUNT(*) FROM lh_chat')->fetchColumn()), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'full-worker') {
    $chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
    $targetChats = max(1000, min($chatCount, (int)(getenv('KOSHOP_BENCH_FULL_CHATS') ?: $chatCount)));
    $worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
    $iterations = max(1, min(5, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 1)));
    $samples = array();

    for ($iteration = 0; $iteration < $iterations; $iteration++) {
        $beforeId = null;
        $scanned = 0;
        $unreadCount = 0;
        $batches = 0;
        $chatQueries = 0;
        $messageQueries = 0;
        $databaseMs = 0.0;
        $decodeMs = 0.0;
        $started = hrtime(true);

        do {
            $chatSql = 'SELECT id, user_status, chat_variables FROM lh_chat WHERE id <= ?';
            $chatParams = array($targetChats);
            if ($beforeId !== null) {
                $chatSql .= ' AND id < ?';
                $chatParams[] = $beforeId;
            }
            $chatSql .= ' ORDER BY id DESC LIMIT 500';

            $queryStarted = hrtime(true);
            $chatStatement = $pdo->prepare($chatSql);
            $chatStatement->execute($chatParams);
            $chats = $chatStatement->fetchAll();
            $databaseMs += (hrtime(true) - $queryStarted) / 1000000;
            $chatQueries++;

            if (!$chats) break;

            $decodeStarted = hrtime(true);
            $markers = benchmarkUnreadMarkers($chats);
            $plan = koshopBuildUnreadQueryPlan($markers);
            $decodeMs += (hrtime(true) - $decodeStarted) / 1000000;

            if ($plan['where'] !== '') {
                $messageSql = 'SELECT chat_id, COUNT(*) AS unread_count FROM lh_msg FORCE INDEX (chat_user_id_id) WHERE (' . $plan['where'] . ') GROUP BY chat_id';
                $queryStarted = hrtime(true);
                $messageStatement = $pdo->prepare($messageSql);
                $messageStatement->execute($plan['params']);
                $counts = $messageStatement->fetchAll();
                $databaseMs += (hrtime(true) - $queryStarted) / 1000000;
                $messageQueries++;
                $unreadCount += array_sum(array_map(static fn($row) => (int)$row['unread_count'], $counts));
            }

            $scanned += count($chats);
            $oldest = end($chats);
            $beforeId = (int)$oldest['id'];
            $batches++;
        } while (count($chats) === 500);

        $elapsedMs = (hrtime(true) - $started) / 1000000;
        if ($scanned !== $targetChats || $unreadCount !== $targetChats) {
            throw new RuntimeException('Full unread scan mismatch: scanned=' . $scanned . ', unread=' . $unreadCount . ', expected=' . $targetChats . ', batches=' . $batches . ', chat_queries=' . $chatQueries . ', message_queries=' . $messageQueries);
        }

        $samples[] = array(
            'elapsed_ms' => round($elapsedMs, 3),
            'database_ms' => round($databaseMs, 3),
            'decode_ms' => round($decodeMs, 3),
            'php_overhead_ms' => round(max(0, $elapsedMs - $databaseMs - $decodeMs), 3),
            'batches' => $batches,
            'chats_scanned' => $scanned,
            'unread_count' => $unreadCount,
            'chat_queries' => $chatQueries,
            'message_queries' => $messageQueries,
            'total_queries' => $chatQueries + $messageQueries,
        );
    }

    echo json_encode(array(
        'worker' => $worker,
        'dataset_chats' => $chatCount,
        'scanned_chats' => $targetChats,
        'iterations' => $iterations,
        'batch_size' => 500,
        'samples' => $samples,
        'scope' => 'Full PHP unread-action query loop simulation; includes chat keyset pagination, chat_variables JSON decoding, and every batched unread SQL query; excludes HTTP/BFF and LHC ORM overhead.',
    ), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'single-worker') {
    $chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
    $targetChats = max(1000, min($chatCount, (int)(getenv('KOSHOP_BENCH_FULL_CHATS') ?: $chatCount)));
    $worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
    $iterations = max(1, min(5, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 1)));

    $sql = buildSingleQueryUnreadSql();

    $explain = $pdo->prepare('EXPLAIN ' . $sql);
    $explain->execute(array($targetChats));
    $queryPlan = array_map(static function ($row) {
        return array(
            'table' => $row['table'] ?? null,
            'access_type' => $row['type'] ?? null,
            'key' => $row['key'] ?? null,
            'estimated_rows' => isset($row['rows']) ? (int)$row['rows'] : null,
            'extra' => $row['Extra'] ?? null,
        );
    }, $explain->fetchAll());

    $statement = $pdo->prepare($sql);
    $samples = array();
    for ($iteration = 0; $iteration < $iterations; $iteration++) {
        $started = hrtime(true);
        $statement->execute(array($targetChats));
        $unreadCount = (int)$statement->fetchColumn();
        $elapsedMs = (hrtime(true) - $started) / 1000000;
        if ($unreadCount !== $targetChats) {
            throw new RuntimeException('Single-query unread mismatch: unread=' . $unreadCount . ', expected=' . $targetChats);
        }
        $samples[] = array(
            'elapsed_ms' => round($elapsedMs, 3),
            'database_ms' => round($elapsedMs, 3),
            'decode_ms' => 0.0,
            'php_overhead_ms' => 0.0,
            'batches' => 1,
            'chats_scanned' => $targetChats,
            'unread_count' => $unreadCount,
            'chat_queries' => 0,
            'message_queries' => 1,
            'total_queries' => 1,
        );
    }

    echo json_encode(array(
        'worker' => $worker,
        'dataset_chats' => $chatCount,
        'scanned_chats' => $targetChats,
        'iterations' => $iterations,
        'query_plan' => $queryPlan,
        'samples' => $samples,
        'scope' => 'Single set-based SQL unread aggregation with message-ID, timestamp and queued-chat fallbacks; uses the actual LHC lh_chat schema, excludes HTTP/BFF and LHC ORM overhead.'
    ), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'cached-single-worker') {
    $chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
    $targetChats = max(1000, min($chatCount, (int)(getenv('KOSHOP_BENCH_FULL_CHATS') ?: $chatCount)));
    $worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
    $iterations = max(1, min(5, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 1)));
    $samples = array();

    for ($iteration = 0; $iteration < $iterations; $iteration++) {
        $started = hrtime(true);
        $stats = array();
        $unreadCount = koshopGetCachedUnreadTotal($pdo, null, 3, $stats);
        if ($unreadCount === null) throw new RuntimeException('Production unread cache helper returned null');
        if ($unreadCount !== $targetChats) {
            throw new RuntimeException('Cached unread count mismatch: unread=' . $unreadCount . ', expected=' . $targetChats);
        }
        $refreshCount = (int)$pdo->query('SELECT refresh_count FROM lh_koshop_unread_cache WHERE id = 1')->fetchColumn();
        $cacheQueries = (int)$stats['query_count'] + 1;
        $unreadQueries = !empty($stats['refreshed']) ? 1 : 0;
        $elapsedMs = (hrtime(true) - $started) / 1000000;
        $samples[] = array(
            'elapsed_ms' => round($elapsedMs, 3),
            'database_ms' => round($elapsedMs, 3),
            'decode_ms' => 0.0,
            'php_overhead_ms' => 0.0,
            'batches' => 1,
            'chats_scanned' => $targetChats,
            'unread_count' => $unreadCount,
            'chat_queries' => 0,
            'message_queries' => $unreadQueries,
            'unread_queries' => $unreadQueries,
            'cache_queries' => $cacheQueries,
            'cache_hit' => (bool)$stats['cache_hit'],
            'cache_refresh_count' => $refreshCount,
            'total_queries' => $cacheQueries + $unreadQueries,
        );
    }

    echo json_encode(array(
        'worker' => $worker,
        'dataset_chats' => $chatCount,
        'scanned_chats' => $targetChats,
        'iterations' => $iterations,
        'samples' => $samples,
        'scope' => 'Production koshopGetCachedUnreadTotal helper with a two-second TTL and MySQL named-lock single-flight; excludes HTTP/BFF and LHC ORM overhead.'
    ), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode !== 'worker') throw new RuntimeException('Mode must be seed, verify-cursors, reset-cache, verify-cache, mix-cursors, worker, full-worker, single-worker, or cached-single-worker.');

$chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
$worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
$iterations = max(1, min(100, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 10)));
$warmupIterations = 3;
$batchSize = 500;
$results = array();
$variants = array(
    'standard' => 'lh_msg FORCE INDEX (chat_id_id)',
    'optimized' => 'lh_msg FORCE INDEX (chat_user_id_id)',
    'automatic' => 'lh_msg',
);
foreach ($variants as $name => $_table) {
    $results[$name] = array('samples_ms' => array(), 'rows_checked' => 0, 'unread_checked' => 0, 'query_plan' => array());
}

for ($iteration = 0; $iteration < $iterations + $warmupIterations; $iteration++) {
    $startChat = (($worker * ($iterations + $warmupIterations) + $iteration) * $batchSize) % ($chatCount - $batchSize + 1) + 1;
    $markers = array();
    for ($chatId = $startChat; $chatId < $startChat + $batchSize; $chatId++) {
        // Each chat has buyer/seller/buyer/seller messages; the cursor sits
        // after the first buyer message, leaving exactly one unread buyer message.
        $markers[] = array(
            'chat_id' => $chatId,
            'has_read_message_id' => true,
            'read_message_id' => (($chatId - 1) * 4) + 2,
            'user_status' => 1,
        );
    }
    $plan = koshopBuildUnreadQueryPlan($markers);
    $variantNames = array_keys($variants);
    $shift = $iteration % count($variantNames);
    $variantOrder = array_merge(array_slice($variantNames, $shift), array_slice($variantNames, 0, $shift));
    foreach ($variantOrder as $variant) {
        $tableClause = $variants[$variant];
        $query = 'SELECT chat_id, COUNT(*) AS unread_count FROM ' . $tableClause . ' WHERE (' . $plan['where'] . ') GROUP BY chat_id';
        $statement = $pdo->prepare($query);
        if ($iteration === 0) {
            $explain = $pdo->prepare('EXPLAIN ' . $query);
            $explain->execute($plan['params']);
            $results[$variant]['query_plan'] = array_map(static function ($row) {
                return array(
                    'table' => $row['table'] ?? null,
                    'access_type' => $row['type'] ?? null,
                    'key' => $row['key'] ?? null,
                    'key_length' => $row['key_len'] ?? null,
                    'ref' => $row['ref'] ?? null,
                    'estimated_rows' => isset($row['rows']) ? (int)$row['rows'] : null,
                    'extra' => $row['Extra'] ?? null,
                );
            }, $explain->fetchAll());
        }
        $started = hrtime(true);
        $statement->execute($plan['params']);
        $rows = $statement->fetchAll();
        $elapsedMs = (hrtime(true) - $started) / 1000000;
        $unread = array_sum(array_map(static fn($row) => (int)$row['unread_count'], $rows));
        if (count($rows) !== $batchSize || $unread !== $batchSize) {
            throw new RuntimeException($variant . ' unread query mismatch: rows=' . count($rows) . ', unread=' . $unread);
        }
        if ($iteration >= $warmupIterations) {
            $results[$variant]['samples_ms'][] = round($elapsedMs, 3);
            $results[$variant]['rows_checked'] += count($rows);
            $results[$variant]['unread_checked'] += $unread;
        }
    }
}

echo json_encode(array('worker' => $worker, 'results' => $results), JSON_THROW_ON_ERROR) . PHP_EOL;
