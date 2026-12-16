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

$mode = (string)($argv[1] ?? 'worker');
$pdo = benchmarkPdo();

if ($mode === 'seed') {
    $chatCount = max(1000, min(200000, (int)($argv[2] ?? 10000)));
    $pdo->exec('DROP TABLE IF EXISTS lh_msg');
    // Match the upstream Live Helper Chat installer schema exactly:
    // PRIMARY KEY(id), chat_id_id(chat_id,id), and user_id(user_id).
    // Do not give the benchmark a composite index that production does not have.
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
        KEY user_id (user_id),
        KEY chat_user_id_id (chat_id, user_id, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
    $insert = $pdo->prepare('INSERT INTO lh_msg (id, msg, meta_msg, time, chat_id, user_id, name_support, del_st) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    $pdo->beginTransaction();
    for ($chatId = 1; $chatId <= $chatCount; $chatId++) {
        for ($offset = 0; $offset < 4; $offset++) {
            $messageId = (($chatId - 1) * 4) + $offset + 1;
            $userId = ($offset % 2) === 0 ? 0 : 1;
            $insert->execute(array($messageId, '', '', 1700000000 + $messageId, $chatId, $userId, '', 0));
        }
        if (($chatId % 500) === 0) {
            $pdo->commit();
            $pdo->beginTransaction();
        }
    }
    if ($pdo->inTransaction()) $pdo->commit();
    echo json_encode(array('seeded_chats' => $chatCount, 'seeded_messages' => $chatCount * 4), JSON_THROW_ON_ERROR) . PHP_EOL;
    exit(0);
}

if ($mode !== 'worker') throw new RuntimeException('Mode must be seed or worker.');

$chatCount = max(1000, (int)(getenv('KOSHOP_BENCH_CHATS') ?: 10000));
$worker = max(0, (int)(getenv('KOSHOP_BENCH_WORKER') ?: 0));
$iterations = max(1, min(100, (int)(getenv('KOSHOP_BENCH_ITERATIONS') ?: 10)));
$batchSize = 500;
$samples = array();
$queryPlan = array();
$rowsChecked = 0;
$unreadChecked = 0;
for ($iteration = 0; $iteration < $iterations; $iteration++) {
    $startChat = (($worker * $iterations + $iteration) * $batchSize) % ($chatCount - $batchSize + 1) + 1;
    $markers = array();
    for ($chatId = $startChat; $chatId < $startChat + $batchSize; $chatId++) {
        // Each synthetic chat has buyer/seller/buyer/seller messages; the cursor
        // sits after the first buyer message, leaving exactly one unread buyer message.
        $markers[] = array(
            'chat_id' => $chatId,
            'has_read_message_id' => true,
            'read_message_id' => (($chatId - 1) * 4) + 2,
            'user_status' => 1,
        );
    }
    $plan = koshopBuildUnreadQueryPlan($markers);
    $query = 'SELECT chat_id, COUNT(*) AS unread_count FROM lh_msg WHERE user_id = 0 AND (' . $plan['where'] . ') GROUP BY chat_id';
    $statement = $pdo->prepare($query);
    if ($iteration === 0) {
        $explain = $pdo->prepare('EXPLAIN ' . $query);
        $explain->execute($plan['params']);
        $queryPlan = array_map(static function ($row) {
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
        throw new RuntimeException('Unread query result mismatch: rows=' . count($rows) . ', unread=' . $unread);
    }
    $samples[] = round($elapsedMs, 3);
    $rowsChecked += count($rows);
    $unreadChecked += $unread;
}

echo json_encode(array(
    'worker' => $worker,
    'samples_ms' => $samples,
    'rows_checked' => $rowsChecked,
    'unread_checked' => $unreadChecked,
    'schema' => 'LHC installer lh_msg schema + koshop index: PRIMARY(id), chat_id_id(chat_id,id), user_id(user_id), chat_user_id_id(chat_id,user_id,id)',
    'query_plan' => $queryPlan,
), JSON_THROW_ON_ERROR) . PHP_EOL;
