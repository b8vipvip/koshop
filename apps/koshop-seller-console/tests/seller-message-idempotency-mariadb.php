<?php
declare(strict_types=1);
class ezcDbInstance {
    public static PDO $db;
    public static function get(): PDO { return self::$db; }
}
[$script, $folder, $mode, $id, $case] = $argv;
$root = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web';
$source = file_get_contents($root . '/modules/lhkoshopchat/api.php');
$start = strpos($source, 'class KoshopIdempotencyException');
$end = strpos($source, 'function koshopUnreadCounts(', $start);
if ($start === false || $end <= $start) throw new RuntimeException('Fixture could not find helpers');
eval(substr($source, $start, $end - $start));
// Verify migration and fresh-install definitions stay identical. Execute the
// migration's SQL verbatim; do not maintain a second MariaDB schema here.
function sellerIdempotencySchema(string $root): string {
    $ddls = [];
    foreach (['cli/lib/install.php', 'lib/core/lhcore/lhupdate.php'] as $file) {
        $contents = file_get_contents($root . '/' . $file);
        $count = preg_match_all('/CREATE TABLE IF NOT EXISTS `lh_koshop_message_idempotency`[^"]+?;/', $contents, $matches);
        if ($count !== 1) throw new RuntimeException('Expected a single ledger schema in ' . $file);
        $ddls[] = str_replace('\n', "\n", $matches[0][0]);
    }
    if ($ddls[0] !== $ddls[1]) throw new RuntimeException('Install and upgrade ledger schemas differ');
    return $ddls[1];
}

if ($mode === 'schema') {
    echo sellerIdempotencySchema($root), PHP_EOL;
    exit;
}

// No external address, credential, or database override. Never drop or reset an
// existing schema; this worker only writes to a fresh per-run service database.
$db = new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_send_ci;charset=utf8mb4',
    'send_fixture', 'send_fixture_password', [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_EMULATE_PREPARES => false
    ]);
if ($db->query('SELECT DATABASE()')->fetchColumn() !== 'koshop_send_ci') throw new RuntimeException('Wrong fixture database');
$db->exec('SET SESSION innodb_lock_wait_timeout = 8');
ezcDbInstance::$db = $db;

if ($mode === 'status-seed') {
    $response = ['ok' => true, 'message' => ['id' => 77, 'content' => 'Committed synthetic reply']];
    $stmt = $db->prepare('INSERT INTO lh_koshop_message_idempotency (chat_id, action, request_id, payload_hash, message_id, response_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    $stmt->execute([(int)$case, 'text', 'status-req-000000001', str_repeat('a', 64), 77, json_encode($response, JSON_THROW_ON_ERROR), time(), time()]);
    exit;
}
if ($mode === 'status') {
    echo json_encode(koshopGetSellerReplyStatus((int)$case, 'text', 'status-req-000000001'), JSON_THROW_ON_ERROR);
    exit;
}
if ($mode === 'status-missing') {
    echo json_encode(koshopGetSellerReplyStatus((int)$case, 'text', 'status-req-000000002'), JSON_THROW_ON_ERROR);
    exit;
}
if ($mode === 'init') {
    if ((int)$db->query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()")->fetchColumn() !== 0) {
        throw new RuntimeException('Fixture database must be empty');
    }
    $db->exec(sellerIdempotencySchema($root));
    $db->exec('CREATE TABLE lh_msg (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, chat_id BIGINT UNSIGNED NOT NULL, msg TEXT NOT NULL) ENGINE=InnoDB');
    exit;
}
$chatId = (int)$case;
if ($mode === 'verify') {
    $messages = $db->prepare('SELECT id, msg FROM lh_msg WHERE chat_id = ?');
    $messages->execute([$chatId]);
    $ledger = $db->prepare('SELECT request_id, message_id FROM lh_koshop_message_idempotency WHERE chat_id = ?');
    $ledger->execute([$chatId]);
    echo json_encode([$messages->fetchAll(PDO::FETCH_ASSOC), $ledger->fetchAll(PDO::FETCH_ASSOC)], JSON_THROW_ON_ERROR);
    exit;
}
if ($mode === 'check-lock') {
    $follower = (int)file_get_contents($folder . '/follower-connection');
    $threads = $db->query('SHOW FULL PROCESSLIST')->fetchAll(PDO::FETCH_ASSOC);
    foreach ($threads as $thread) {
        if ((int)$thread['Id'] === $follower && (float)($thread['Time'] ?? 0) >= 1
            && preg_match('/^(DELETE|INSERT).*lh_koshop_message_idempotency/i', (string)$thread['Info'])) {
            echo json_encode(true);
            exit;
        }
    }
    echo json_encode(false);
    exit;
}
$content = $mode === 'conflict' ? 'Different synthetic payload' : 'Synthetic payload';
if ($id === 'B') {
    file_put_contents($folder . '/follower-connection.tmp', (string)$db->query('SELECT CONNECTION_ID()')->fetchColumn());
    rename($folder . '/follower-connection.tmp', $folder . '/follower-connection');
}
try {
    $result = koshopExecuteIdempotentSellerReply($chatId, 'text', 'test-req-000000001', koshopSellerReplyPayloadHash('text', ['content' => $content]),
        function () use ($db, $mode, $folder, $content, $id, $chatId): array {
            touch($folder.'/callback-'.$id);
            $stmt = $db->prepare('INSERT INTO lh_msg(chat_id,msg) VALUES(?,?)');
            $stmt->execute([$chatId, $content]);
            $messageId = (int)$db->lastInsertId();
            if ($id === 'A' && $mode !== 'lost-response') {
                $until = microtime(true) + 7;
                do {
                    clearstatcache();
                    if (file_exists($folder.'/release')) break;
                    usleep(1000);
                } while (microtime(true) < $until);
                if (!file_exists($folder.'/release')) throw new RuntimeException('local fixture timed out');
                if ($mode === 'rollback') throw new RuntimeException('synthetic callback failure');
            }
            return ['ok' => true, 'message' => ['id' => $messageId, 'content' => $content]];
        });
    if ($mode === 'lost-response') {
        // Simulate a committed request whose HTTP response is lost when the worker is killed.
        file_put_contents($folder . '/committed', '1');
        $until = microtime(true) + 10;
        do {
            clearstatcache();
            if (file_exists($folder . '/release-lost')) break;
            usleep(1000);
        } while (microtime(true) < $until);
        if (!file_exists($folder . '/release-lost')) throw new RuntimeException('lost-response fixture timed out');
    }
    echo json_encode($result);
} catch (KoshopIdempotencyException $e) {
    echo json_encode(['status' => $e->httpStatus]);
} catch (RuntimeException $e) {
    if ($e->getMessage() !== 'synthetic callback failure') throw $e;
    echo json_encode(['rolledBack' => true]);
}
