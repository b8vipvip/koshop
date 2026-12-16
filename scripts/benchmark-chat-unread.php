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

$mode = (string)($argv[1] ?? 'worker');
$pdo = benchmarkPdo();

if ($mode === 'seed') {
    $chatCount = max(1000, min(200000, (int)($argv[2] ?? 10000)));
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

    for ($batchStart = 1; $batchStart <= $chatCount; $batchStart += 500) {
        $rows = array();
        $batchEnd = min($chatCount, $batchStart + 499);
        for ($chatId = $batchStart; $chatId <= $batchEnd; $chatId++) {
            for ($offset = 0; $offset < 4; $offset++) {
                $messageId = (($chatId - 1) * 4) + $offset + 1;
                $userId = ($offset % 2) === 0 ? 0 : 1;
                $rows[] = array($messageId, '', '', 1700000000 + $messageId, $chatId, $userId, '', 0);
            }
        }
        $pdo->beginTransaction();
        insertBenchmarkRows($pdo, $rows);
        $pdo->commit();
    }

    // Keep the original LHC indexes and add the candidate index to the same
    // table. Both forced-index variants therefore read identical rows/pages.
    $pdo->exec('ALTER TABLE lh_msg ADD INDEX chat_user_id_id (chat_id, user_id, id)');
    $pdo->query('ANALYZE TABLE lh_msg')->fetchAll();
    echo json_encode(array('seeded_chats' => $chatCount, 'seeded_messages' => $chatCount * 4), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode !== 'worker') throw new RuntimeException('Mode must be seed or worker.');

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
