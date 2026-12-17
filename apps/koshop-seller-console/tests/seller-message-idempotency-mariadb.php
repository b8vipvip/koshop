<?php
declare(strict_types=1);

// Run only against the disposable database started by the CI service.
function check(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

class FixtureDb extends PDO {
    public bool $failMigration = false;
    public bool $loseCommitReply = false;
    public function query(string $query, ?int $fetchMode = null, mixed ...$fetchModeArgs): PDOStatement|false {
        if ($this->failMigration && str_contains($query, 'CREATE TABLE IF NOT EXISTS `lh_koshop_message_idempotency`')) {
            throw new PDOException('synthetic DDL failure');
        }
        return $fetchMode === null ? parent::query($query) : parent::query($query, $fetchMode, ...$fetchModeArgs);
    }
    public function commit(): bool {
        $ok = parent::commit();
        if ($this->loseCommitReply) {
            $this->loseCommitReply = false;
            throw new PDOException('synthetic lost COMMIT response after durability');
        }
        return $ok;
    }
}
class ezcDbInstance {
    public static FixtureDb $db;
    public static function get(): FixtureDb { return self::$db; }
}
class erLhcoreClassModelChatArchiveRange {
    public static function getList(array $options): array { return []; }
}
class FixtureMailArchive {
    public static function getList(array $options): array { return []; }
}
class_alias(FixtureMailArchive::class, 'LiveHelperChat\\Models\\mailConv\\Archive\\Range');
class erLhcoreClassModelChatConfig {
    public static bool $disableCache = false;
    public static function fetch(string $key): object {
        return (object)['current_value' => ezcDbInstance::get()->query("SELECT value FROM lh_chat_config WHERE identifier = 'version_updates'")->fetchColumn()];
    }
}

function connectFixture(): FixtureDb {
    $dsn = (string)getenv('KOSHOP_IDEMPOTENCY_DSN');
    check(str_starts_with($dsn, 'mysql:'), 'Dedicated MySQL DSN required');
    $db = new FixtureDb($dsn, (string)getenv('KOSHOP_IDEMPOTENCY_USER'), (string)getenv('KOSHOP_IDEMPOTENCY_PASSWORD'), [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_EMULATE_PREPARES => false,
        PDO::ATTR_CASE => PDO::CASE_LOWER,
    ]);
    check($db->query('SELECT DATABASE()')->fetchColumn() === 'koshop_idempotency_test', 'Refusing to use a non-test database');
    return $db;
}

$root = dirname(__DIR__, 3);
$source = file_get_contents($root . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$start = strpos($source, 'class KoshopIdempotencyException');
$end = strpos($source, 'function koshopUnreadCounts(', $start);
check($start !== false && $end > $start, 'Production idempotency helpers missing');
eval(substr($source, $start, $end - $start));
$db = ezcDbInstance::$db = connectFixture();
$req = 'mysql-concurrent-request-001';
$hash = koshopSellerReplyPayloadHash('text', ['content' => 'concurrent']);

function insertFixtureMessage(PDO $db, int $chat, string $content): array {
    $statement = $db->prepare('INSERT INTO lh_msg (chat_id, user_id, msg) VALUES (?, 1, ?)');
    $statement->execute([$chat, $content]);
    return ['ok' => true, 'message' => ['id' => (int)$db->lastInsertId(), 'content' => $content]];
}

if (($argv[1] ?? '') === 'worker') {
    $barrier = $argv[2];
    $deadline = microtime(true) + 10;
    while (!is_file($barrier) && microtime(true) < $deadline) { clearstatcache(); usleep(10000); }
    check(is_file($barrier), 'Concurrent start barrier timed out');
    $result = koshopExecuteIdempotentSellerReply(44, 'text', $req, $hash, function () use ($db) {
        $response = insertFixtureMessage($db, 44, 'concurrent');
        usleep(250000); // Keep the reservation locked while other clients contend.
        return $response;
    });
    echo json_encode($result, JSON_THROW_ON_ERROR);
    exit(0);
}

require_once $root . '/third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php';
$db->exec('CREATE TABLE lh_msg (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, chat_id BIGINT UNSIGNED NOT NULL, user_id INT NOT NULL, msg TEXT NOT NULL) ENGINE=InnoDB');
$db->exec('CREATE TABLE lh_chat_config (identifier VARCHAR(64) PRIMARY KEY, value VARCHAR(32) NOT NULL) ENGINE=InnoDB');
$db->exec("INSERT INTO lh_chat_config VALUES ('version_updates', '354')");
$definition = ['tables' => [], 'tables_indexes' => [], 'tables_data' => []];
check(erLhcoreClassUpdate::DB_VERSION >= 355, 'DB_VERSION must include idempotency migration');

// Exercise the real updater with a fault injected into the idempotency DDL.
// A similarly named table must not satisfy the exact-name existence check.
$db->exec('CREATE TABLE lhXkoshopXmessageXidempotency (id INT PRIMARY KEY)');
$db->failMigration = true;
$errors = erLhcoreClassUpdate::doTablesUpdate($definition);
check(count($errors) > 0, 'Injected DDL error must be reported');
check((int)$db->query('SELECT value FROM lh_chat_config')->fetchColumn() === 354, 'Failed DDL must not mark the schema as upgraded');
$db->failMigration = false;
check(erLhcoreClassUpdate::doTablesUpdate($definition) === [], 'Migration retry failed');
check((int)$db->query('SELECT value FROM lh_chat_config')->fetchColumn() === erLhcoreClassUpdate::DB_VERSION, 'Successful migration must advance version');
check(erLhcoreClassUpdate::doTablesUpdate($definition) === [], 'Migration must be repeatable');
$engine = $db->query("SELECT engine FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'lh_koshop_message_idempotency'")->fetchColumn();
check(strtolower((string)$engine) === 'innodb', 'Idempotency table must be transactional');
$index = $db->query("SELECT column_name FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'lh_koshop_message_idempotency' AND index_name = 'chat_action_request' AND non_unique = 0 ORDER BY seq_in_index")->fetchAll(PDO::FETCH_COLUMN);
check($index === ['chat_id', 'action', 'request_id'], 'Expected composite unique reservation index');
echo "PASS DB_VERSION 355: failed DDL, retry, repeat, InnoDB, unique index.\n";

// Verify that the send helper never touches a caller-owned transaction,
// including the cleanup of expired ledger rows.
$db->exec("INSERT INTO lh_koshop_message_idempotency (chat_id,action,request_id,payload_hash,created_at,updated_at) VALUES (1,'text','expired-reservation-00001','" . str_repeat('a', 64) . "',1,1)");
$db->beginTransaction();
try {
    koshopExecuteIdempotentSellerReply(44, 'text', $req, $hash, fn() => throw new RuntimeException('must not create in caller transaction'));
    throw new RuntimeException('Nested transaction should fail');
} catch (KoshopIdempotencyException $e) {
    check($e->httpStatus === 503 && $db->inTransaction(), 'Guard must preserve caller transaction');
    check((int)$db->query("SELECT COUNT(*) FROM lh_koshop_message_idempotency WHERE chat_id=1")->fetchColumn() === 1, 'Guard must not delete expired rows inside caller transaction');
} finally { $db->rollBack(); }

$barrier = tempnam(sys_get_temp_dir(), 'koshop-barrier-');
unlink($barrier);
$workers = [];
try {
    for ($i = 0; $i < 8; $i++) {
        $proc = proc_open([PHP_BINARY, __FILE__, 'worker', $barrier], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
        check(is_resource($proc), 'Failed to launch concurrent worker');
        fclose($pipes[0]);
        $workers[] = [$proc, $pipes];
    }
    touch($barrier);
    $ids = [];
    $replays = 0;
    foreach ($workers as $i => [$proc, $pipes]) {
        $stdout = stream_get_contents($pipes[1]);
        $stderr = stream_get_contents($pipes[2]);
        fclose($pipes[1]); fclose($pipes[2]);
        $status = proc_close($proc);
        unset($workers[$i]);
        check($status === 0, 'Concurrent worker failed: ' . $stderr);
        $response = json_decode($stdout, true, 512, JSON_THROW_ON_ERROR);
        $ids[] = (int)$response['message']['id'];
        if (!empty($response['idempotentReplay'])) $replays++;
    }
    check(count(array_unique($ids)) === 1 && $ids[0] > 0 && $replays === 7, 'Eight contenders must receive the same result, seven replays');
    check((int)$db->query('SELECT COUNT(*) FROM lh_msg WHERE chat_id=44')->fetchColumn() === 1, 'Concurrent requests inserted duplicate messages');
    try {
        koshopExecuteIdempotentSellerReply(44, 'text', $req, str_repeat('b', 64), fn() => throw new RuntimeException('conflict callback ran'));
        throw new RuntimeException('Expected payload conflict');
    } catch (KoshopIdempotencyException $e) { check($e->httpStatus === 409, 'Wrong payload conflict status'); }
    $other = koshopExecuteIdempotentSellerReply(45, 'text', $req, $hash, fn() => insertFixtureMessage($db, 45, 'other chat'));
    check($other['message']['id'] !== $ids[0], 'Different chats must have independent reservations');
    echo "PASS MariaDB: 8 concurrent clients, 1 insertion, 7 replays, conflict and chat isolation.\n";
} finally {
    foreach ($workers as [$proc, $pipes]) {
        proc_terminate($proc);
        foreach ([1, 2] as $n) if (is_resource($pipes[$n])) fclose($pipes[$n]);
        proc_close($proc);
    }
    if (is_file($barrier)) unlink($barrier);
}

$file = tempnam(sys_get_temp_dir(), 'koshop-media-');
$uncertainFile = tempnam(sys_get_temp_dir(), 'koshop-media-');
$rollbackReq = 'mysql-media-rollback-000001';
$uncertainReq = 'mysql-media-uncertain-00001';
$mediaHash = koshopSellerReplyPayloadHash('media', ['sha' => 'fixture']);
try {
    try {
        koshopExecuteIdempotentSellerReply(46, 'media', $rollbackReq, $mediaHash, function () use ($db, $file) {
            file_put_contents($file, 'media');
            insertFixtureMessage($db, 46, $file);
            throw new RuntimeException('synthetic callback failure');
        }, fn() => koshopCleanupRolledBackMedia([$file]));
        throw new RuntimeException('Expected rollback');
    } catch (RuntimeException $e) { check($e->getMessage() === 'synthetic callback failure', 'Original rollback error must propagate'); }
    check(!is_file($file) && (int)$db->query('SELECT COUNT(*) FROM lh_msg WHERE chat_id=46')->fetchColumn() === 0, 'Confirmed rollback must delete only uncommitted media and message');
    $retry = koshopExecuteIdempotentSellerReply(46, 'media', $rollbackReq, $mediaHash, fn() => insertFixtureMessage($db, 46, 'retry'));
    check($retry['ok'] === true, 'A rolled-back key must be reusable');

    $db->loseCommitReply = true;
    try {
        koshopExecuteIdempotentSellerReply(47, 'media', $uncertainReq, $mediaHash, function () use ($db, $uncertainFile) {
            file_put_contents($uncertainFile, 'durable media');
            return insertFixtureMessage($db, 47, $uncertainFile);
        }, fn() => koshopCleanupRolledBackMedia([$uncertainFile]));
        throw new RuntimeException('Expected uncertain commit response');
    } catch (KoshopIdempotencyException $e) { check($e->httpStatus === 503, 'An uncertain commit must be retryable'); }
    check(is_file($uncertainFile), 'A committed upload must survive a lost commit response');
    $db = ezcDbInstance::$db = connectFixture();
    $replayed = koshopExecuteIdempotentSellerReply(47, 'media', $uncertainReq, $mediaHash, fn() => throw new RuntimeException('Replay must not recreate media'));
    check(!empty($replayed['idempotentReplay']) && $replayed['message']['content'] === $uncertainFile, 'Retry on new connection must replay the durable media response');
    check((int)$db->query('SELECT COUNT(*) FROM lh_msg WHERE chat_id=47')->fetchColumn() === 1, 'Lost commit response must not duplicate messages');
    echo "PASS media: confirmed rollback cleanup, retry, lost COMMIT response preservation, reconnect replay.\n";
} finally {
    foreach ([$file, $uncertainFile] as $path) if (is_file($path)) unlink($path);
}
