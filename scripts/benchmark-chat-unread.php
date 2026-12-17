<?php
declare(strict_types=1);

require_once __DIR__ . '/../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-query-plan.php';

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
    $tuple = '(?,?,?,?)';
    $sql = 'INSERT INTO lh_chat (id, user_status, chat_variables, identifier) VALUES '
        . implode(',', array_fill(0, count($rows), $tuple));
    $params = array();
    foreach ($rows as $row) foreach ($row as $value) $params[] = $value;
    $statement = $pdo->prepare($sql);
    $statement->execute($params);
}

function buildSingleQueryUnreadSql(bool $perChat = false): string {
    $identityJson = "CASE WHEN BINARY LEFT(c.identifier, 7) = BINARY 'koshop:' THEN CONVERT(FROM_BASE64(SUBSTRING(c.identifier, 8)) USING utf8mb4) END";
    $identityReadId = "CASE WHEN JSON_VALID($identityJson) THEN JSON_EXTRACT($identityJson, '$.koshop_seller_read_message_id') END";
    $chatReadId = "CASE WHEN JSON_VALID(c.chat_variables) THEN JSON_EXTRACT(c.chat_variables, '$.koshop_seller_read_message_id') END";
    $readId = "COALESCE($identityReadId, $chatReadId)";
    $identityReadAt = "CASE WHEN JSON_VALID($identityJson) THEN JSON_EXTRACT($identityJson, '$.koshop_seller_read_at') END";
    $chatReadAt = "CASE WHEN JSON_VALID(c.chat_variables) THEN JSON_EXTRACT(c.chat_variables, '$.koshop_seller_read_at') END";
    $readAt = "COALESCE($identityReadAt, $chatReadAt)";

    // Match PHP integer casts for the supported integer/null cursor fixtures.
    // This remains benchmark-only: noncanonical base64 and arbitrary JSON values
    // require separate production compatibility handling.
    $idValue = "CASE WHEN JSON_TYPE($readId) = 'NULL' THEN 0 ELSE CAST(JSON_UNQUOTE($readId) AS SIGNED) END";
    $atValue = "CASE WHEN JSON_TYPE($readAt) = 'NULL' THEN 0 ELSE CAST(JSON_UNQUOTE($readAt) AS SIGNED) END";
    $select = $perChat ? "c.id AS chat_id, COUNT(*) AS unread_count" : "COUNT(*) AS unread_count";
    return "SELECT $select
        FROM lh_chat AS c
        STRAIGHT_JOIN lh_msg AS m FORCE INDEX (chat_user_id_id)
            ON m.chat_id = c.id AND m.user_id = 0
        WHERE c.id <= ?
          AND (
            ($readId IS NOT NULL AND CAST(m.id AS SIGNED) > ($idValue))
            OR ($readId IS NULL AND $readAt IS NOT NULL AND m.time > ($atValue))
            OR ($readId IS NULL AND $readAt IS NULL AND c.user_status = 0 AND m.time > 0)
          )" . ($perChat ? " GROUP BY c.id" : "");
}

function benchmarkUnreadMarkers(array $chats): array {
    $markers = array();
    foreach ($chats as $chat) {
        $variables = json_decode((string)$chat['chat_variables'], true);
        if (!is_array($variables)) $variables = array();
        $identifier = (string)($chat['identifier'] ?? '');
        if (strpos($identifier, 'koshop:') === 0) {
            $identity = json_decode((string)base64_decode(substr($identifier, 7)), true);
            if (is_array($identity)) $variables = array_merge($variables, $identity);
        }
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
        identifier LONGTEXT NOT NULL,
        PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
    $pdo->exec('CREATE TABLE lh_koshop_unread_cache (
        id TINYINT UNSIGNED NOT NULL,
        unread_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
        refreshed_at BIGINT UNSIGNED NOT NULL DEFAULT 0,
        refresh_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
        PRIMARY KEY (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
    $pdo->exec('INSERT INTO lh_koshop_unread_cache (id, unread_count, refreshed_at, refresh_count) VALUES (1, 0, 0, 0)');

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
                json_encode(array('koshop_seller_read_message_id' => (($chatId - 1) * 4) + 2), JSON_THROW_ON_ERROR),
                ''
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
        identifier LONGTEXT NOT NULL,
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
    $identity = static fn(array $v): string => 'koshop:' . base64_encode(json_encode($v, JSON_THROW_ON_ERROR));
    // Each chat receives buyer(10), seller(20), buyer(30), seller(40).
    // IDs are based on the chat ID, so each fixture specifies its own cursor.
    $cases = array(
        array('message id', 1, $encode(array($idKey => 2)), '', 1),
        array('timestamp', 1, $encode(array($atKey => 10)), '', 1),
        array('queued', 0, '{}', '', 2),
        array('active, no cursor', 1, '{}', '', 0),
        array('uppercase prefix ignored', 1, $encode(array($idKey => 20)), 'KOSHOP:' . base64_encode($encode(array($idKey => 0))), 0),
        array('negative message id', 1, $encode(array($idKey => -1)), '', 2),
        array('negative timestamp', 1, $encode(array($atKey => -1)), '', 2),
        array('null identity overrides stored id', 1, $encode(array($idKey => 32, $atKey => 40)), $identity(array($idKey => null)), 2),
        array('null timestamp present', 1, $encode(array($atKey => null)), '', 2),
        array('id takes priority over identity timestamp', 0, $encode(array($idKey => 40)), $identity(array($atKey => 0)), 0),
        array('identity id overrides stored timestamp', 1, $encode(array($atKey => 40)), $identity(array($idKey => 42)), 1),
        array('invalid identifier json', 0, '{}', 'koshop:' . base64_encode('{bad'), 2),
        array('invalid stored json', 1, '{bad', '', 0),
        array('numeric string id', 1, $encode(array($idKey => '54')), '', 1),
        array('zero id present', 1, $encode(array($idKey => 0, $atKey => 40)), '', 2),
        array('invalid identifier base64', 0, '{}', 'koshop:!!!!', 2),
    );
    $chatRows = array();
    $rows = array();
    $expected = array();
    foreach ($cases as $index => [$label, $status, $variables, $identifier, $unread]) {
        $id = $index + 1;
        $chatRows[] = array($id, $status, $variables, $identifier);
        $expected[$id] = $unread;
        for ($offset = 0; $offset < 4; $offset++) {
            $rows[] = array(($id - 1) * 4 + $offset + 1, '', '', ($offset + 1) * 10, $id, $offset % 2, '', 0);
        }
    }
    insertBenchmarkChatRows($pdo, $chatRows);
    insertBenchmarkRows($pdo, $rows);
    $chats = $pdo->query('SELECT id, user_status, chat_variables, identifier FROM lh_chat ORDER BY id')->fetchAll();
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
    $pdo->exec('UPDATE lh_koshop_unread_cache SET unread_count = 0, refreshed_at = 0, refresh_count = 0 WHERE id = 1');
    echo json_encode(array('cache_reset' => true), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'mix-cursors') {
    // Exercise the same cursor precedence as koshopChatVariables():
    // identifier JSON overrides chat_variables JSON.
    $pdo->exec("UPDATE lh_chat
        SET user_status = CASE WHEN MOD(id, 4) = 3 THEN 0 ELSE 1 END,
            chat_variables = CASE
                WHEN MOD(id, 20) = 1 THEN JSON_OBJECT('koshop_seller_read_at', 1700000000 + (((id - 1) * 4) + 3))
                WHEN MOD(id, 4) = 1 THEN JSON_OBJECT('koshop_seller_read_message_id', ((id - 1) * 4) + 2)
                WHEN MOD(id, 4) = 2 THEN JSON_OBJECT('koshop_seller_read_at', 1700000000 + (((id - 1) * 4) + 2))
                ELSE JSON_OBJECT()
            END,
            identifier = CASE
                WHEN MOD(id, 20) = 1 THEN CONCAT('koshop:', TO_BASE64(JSON_OBJECT('koshop_seller_read_message_id', ((id - 1) * 4) + 2)))
                ELSE ''
            END");
    $pdo->exec('UPDATE lh_koshop_unread_cache SET unread_count = 0, refreshed_at = 0, refresh_count = 0 WHERE id = 1');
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
            $chatSql = 'SELECT id, user_status, chat_variables, identifier FROM lh_chat WHERE id <= ?';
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
        'scope' => 'Single set-based SQL unread aggregation with message-ID, timestamp, queued-chat and identifier-overrides; excludes HTTP/BFF and LHC ORM overhead.'
    ), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode === 'cached-single-worker') {
    $chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
    $targetChats = max(1000, min($chatCount, (int)(getenv('KOSHOP_BENCH_FULL_CHATS') ?: $chatCount)));
    $worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
    $iterations = max(1, min(5, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 1)));
    $cacheTtlSeconds = 2;
    $lockName = 'koshop_unread_benchmark';
    $sql = buildSingleQueryUnreadSql();
    $statement = $pdo->prepare($sql);
    $cacheRead = $pdo->prepare('SELECT unread_count, refreshed_at, refresh_count FROM lh_koshop_unread_cache WHERE id = 1');
    $cacheWrite = $pdo->prepare('UPDATE lh_koshop_unread_cache SET unread_count = ?, refreshed_at = ?, refresh_count = refresh_count + 1 WHERE id = 1');
    $samples = array();

    for ($iteration = 0; $iteration < $iterations; $iteration++) {
        $started = hrtime(true);
        $cacheQueries = 0;
        $unreadQueries = 0;
        $cacheHit = false;

        $cacheRead->execute();
        $cacheQueries++;
        $cached = $cacheRead->fetch(PDO::FETCH_ASSOC);
        if (!is_array($cached)) throw new RuntimeException('Unread cache row is missing');

        if (time() - (int)$cached['refreshed_at'] <= $cacheTtlSeconds) {
            $unreadCount = (int)$cached['unread_count'];
            $cacheHit = true;
        } else {
            $lockStatement = $pdo->query("SELECT GET_LOCK('$lockName', 10)");
            $cacheQueries++;
            if ((int)$lockStatement->fetchColumn() !== 1) {
                throw new RuntimeException('Timed out waiting for the shared unread refresh lock');
            }
            try {
                $cacheRead->execute();
                $cacheQueries++;
                $cached = $cacheRead->fetch(PDO::FETCH_ASSOC);
                if (!is_array($cached)) throw new RuntimeException('Unread cache row disappeared');

                if (time() - (int)$cached['refreshed_at'] <= $cacheTtlSeconds) {
                    $unreadCount = (int)$cached['unread_count'];
                    $cacheHit = true;
                } else {
                    $statement->execute(array($targetChats));
                    $unreadCount = (int)$statement->fetchColumn();
                    $unreadQueries++;
                    if ($unreadCount !== $targetChats) {
                        throw new RuntimeException('Cached single-query unread mismatch: unread=' . $unreadCount . ', expected=' . $targetChats);
                    }
                    $cacheWrite->execute(array($unreadCount, time()));
                    $cacheQueries++;
                }
            } finally {
                $pdo->query("SELECT RELEASE_LOCK('$lockName')")->fetchColumn();
                $cacheQueries++;
            }
        }

        if ($unreadCount !== $targetChats) {
            throw new RuntimeException('Cached unread count mismatch: unread=' . $unreadCount . ', expected=' . $targetChats);
        }
        $refreshCount = (int)$pdo->query('SELECT refresh_count FROM lh_koshop_unread_cache WHERE id = 1')->fetchColumn();
        $cacheQueries++;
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
            'cache_hit' => $cacheHit,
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
        'scope' => 'Single-flight shared unread cache with a 2-second TTL and a MySQL named lock; includes cache/lock query latency, excludes HTTP/BFF and LHC ORM overhead.'
    ), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode !== 'worker') throw new RuntimeException('Mode must be seed, verify-cursors, reset-cache, mix-cursors, worker, full-worker, single-worker, or cached-single-worker.');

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
