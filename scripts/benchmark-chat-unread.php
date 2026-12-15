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
    $pdo->exec('CREATE TABLE lh_msg (
        id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
        chat_id BIGINT UNSIGNED NOT NULL,
        user_id INT NOT NULL,
        time INT NOT NULL,
        KEY idx_chat_user_id (chat_id, user_id, id)
    ) ENGINE=InnoDB');
    $insert = $pdo->prepare('INSERT INTO lh_msg (id, chat_id, user_id, time) VALUES (?, ?, ?, ?)');
    $pdo->beginTransaction();
    for ($chatId = 1; $chatId <= $chatCount; $chatId++) {
        for ($offset = 0; $offset < 4; $offset++) {
            $messageId = (($chatId - 1) * 4) + $offset + 1;
            $userId = ($offset % 2) === 0 ? 0 : 1;
            $insert->execute(array($messageId, $chatId, $userId, 1700000000 + $messageId));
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
$rowsChecked = 0;
$unreadChecked = 0;
$sql = 'SELECT chat_id, COUNT(*) AS unread_count FROM lh_msg WHERE user_id = 0 AND (' . str_repeat('', 0);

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
), JSON_THROW_ON_ERROR) . PHP_EOL;
