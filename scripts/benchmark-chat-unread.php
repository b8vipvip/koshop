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

function createBenchmarkTable(PDO $pdo, string $table, bool $optimized): void {
    if (!in_array($table, array('lh_msg_standard', 'lh_msg_optimized'), true)) {
        throw new InvalidArgumentException('Invalid benchmark table name.');
    }
    $index = $optimized ? ', KEY chat_user_id_id (chat_id, user_id, id)' : '';
    $pdo->exec("CREATE TABLE {$table} (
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
        KEY user_id (user_id){$index}
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
}

$mode = (string)($argv[1] ?? 'worker');
$pdo = benchmarkPdo();

if ($mode === 'seed') {
    $chatCount = max(1000, min(200000, (int)($argv[2] ?? 10000)));
    $pdo->exec('DROP TABLE IF EXISTS lh_msg_standard');
    $pdo->exec('DROP TABLE IF EXISTS lh_msg_optimized');
    createBenchmarkTable($pdo, 'lh_msg_standard', false);
    createBenchmarkTable($pdo, 'lh_msg_optimized', true);
    $insertBatch = static function (string $table, array $rows) use ($pdo): void {
        if (!in_array($table, array('lh_msg_standard', 'lh_msg_optimized'), true)) {
            throw new InvalidArgumentException('Invalid benchmark table name.');
        }
        if (!$rows) return;
        $tuple = '(' . implode(',', array_fill(0, 8, '?')) . ')';
        $sql = 'INSERT INTO ' . $table . ' (id, msg, meta_msg, time, chat_id, user_id, name_support, del_st) VALUES '
            . implode(',', array_fill(0, count($rows), $tuple));
        $params = array();
        foreach ($rows as $row) foreach ($row as $value) $params[] = $value;
        $statement = $pdo->prepare($sql);
        $statement->execute($params);
    };
    for ($batchStart = 1; $batchStart <= $chatCount; $batchStart += 500) {
        $standardRows = array();
        $optimizedRows = array();
        $batchEnd = min($chatCount, $batchStart + 499);
        for ($chatId = $batchStart; $chatId <= $batchEnd; $chatId++) {
            for ($offset = 0; $offset < 4; $offset++) {
                $messageId = (($chatId - 1) * 4) + $offset + 1;
                $userId = ($offset % 2) === 0 ? 0 : 1;
                $row = array($messageId, '', '', 1700000000 + $messageId, $chatId, $userId, '', 0);
                $standardRows[] = $row;
                $optimizedRows[] = $row;
            }
        }
        $pdo->beginTransaction();
        $insertBatch('lh_msg_standard', $standardRows);
        $insertBatch('lh_msg_optimized', $optimizedRows);
        $pdo->commit();
    }
    echo json_encode(array('seeded_chats' => $chatCount, 'seeded_messages_per_schema' => $chatCount * 4), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode !== 'worker') throw new RuntimeException('Mode must be seed or worker.');

$chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
$worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
$iterations = max(1, min(100, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 10)));
$batchSize = 500;
$results = array(
    'standard' => array('samples_ms' => array(), 'rows_checked' => 0, 'unread_checked' => 0, 'query_plan' => array()),
    'optimized' => array('samples_ms' => array(), 'rows_checked' => 0, 'unread_checked' => 0, 'query_plan' => array()),
);
$tables = array('standard' => 'lh_msg_standard', 'optimized' => 'lh_msg_optimized');

for ($iteration = 0; $iteration < $iterations; $iteration++) {
    $startChat = (($worker * $iterations + $iteration) * $batchSize) % ($chatCount - $batchSize + 1) + 1;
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
    $variantOrder = ($iteration % 2) === 0 ? array('standard', 'optimized') : array('optimized', 'standard');
    foreach ($variantOrder as $variant) {
        $table = $tables[$variant];
        $query = 'SELECT chat_id, COUNT(*) AS unread_count FROM ' . $table . ' WHERE user_id = 0 AND (' . $plan['where'] . ') GROUP BY chat_id';
        $statement = $pdo->prepare($query);
        if ($iteration === 0) {
            $explain = $pdo->prepare('EXPLAIN ' . $query);
            $explain->execute($plan['params']);
            $results[$variant]['query_plan'] = array_map(static function ($row) {
                return array(
                    'table' => $row['table'] ?? null,
                    'access_type' => $row['type'] ?? null,
                    'key' => $row['key'] ?? null,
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
        $results[$variant]['samples_ms'][] = round($elapsedMs, 3);
        $results[$variant]['rows_checked'] += count($rows);
        $results[$variant]['unread_checked'] += $unread;
    }
}

echo json_encode(array('worker' => $worker, 'results' => $results), JSON_THROW_ON_ERROR) . PHP_EOL;
