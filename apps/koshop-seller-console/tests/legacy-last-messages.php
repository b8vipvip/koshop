<?php

function expect($actual, $expected, string $reason): void {
    if ($actual !== $expected) throw new RuntimeException($reason);
}

class FixtureDb extends PDO {
    public int $batches = 0;
    public int $aggregateFallbacks = 0;
    public bool $failBatch = false;
    public bool $failAggregate = false;

    public function prepare(string $query, array $options = []): PDOStatement|false {
        if (str_contains($query, 'AS wanted')) {
            ++$this->batches;
            if ($this->failBatch) throw new PDOException('synthetic batch failure');
        }
        if (str_contains($query, 'MAX(id) AS latest_id')) {
            ++$this->aggregateFallbacks;
            if ($this->failAggregate) throw new PDOException('synthetic aggregate fallback failure');
        }
        return parent::prepare($query, $options);
    }
}

class ezcDbInstance {
    public static FixtureDb $db;
    public static function get(): FixtureDb { return self::$db; }
}

class erLhcoreClassModelmsg {
    public static int $individual = 0;
    public static int $cached = 0;

    public static function getList(array $options): array {
        if (isset($options['filterin']['id'])) {
            ++self::$cached;
            $ids = $options['filterin']['id'];
            $sql = 'SELECT id, chat_id, msg, time, meta_msg FROM lh_msg WHERE id IN (' .
                implode(',', array_fill(0, count($ids), '?')) . ')';
        } else {
            ++self::$individual;
            $ids = [$options['filter']['chat_id']];
            $sql = 'SELECT id, chat_id, msg, time, meta_msg FROM lh_msg WHERE chat_id = ? ORDER BY id DESC LIMIT 1';
        }
        $stmt = ezcDbInstance::get()->prepare($sql);
        $stmt->execute($ids);
        return $stmt->fetchAll(PDO::FETCH_OBJ);
    }
}

function koshopSafeProp($row, $key, $default) { return $row->$key ?? $default; }
function koshopUnreadCounts($chats) { return [1 => 4]; }
function chatItem($chat, $last, $unread) {
    return [(int)$chat->id, $last->msg ?? null, (int)($last->time ?? $chat->time), $unread];
}

// Evaluate the production lookup functions with disposable storage and local model stubs.
$source = file_get_contents($argv[1] ?? dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$start = strpos($source, 'function koshopLegacyLastMessages(');
$end = strpos($source, 'function koshopAttachment(');
expect($start !== false && $end > $start, true, 'Missing production batched lookup functions');
expect(strpos($source, 'Batched legacy last-message lookup failed; using grouped fallback') !== false, true,
    'A failed optimized lookup must fall back to one grouped query');
expect(strpos($source, 'Grouped legacy last-message fallback failed; leaving messages unavailable') !== false, true,
    'A failed grouped fallback must be logged without per-chat retries');
expect(strpos($source, 'function koshopLastMessage(') === false, true,
    'The obsolete per-conversation last-message query helper must be removed');
eval(substr($source, $start, $end - $start));

$dsn = getenv('KOSHOP_FIXTURE_DSN') ?: 'sqlite::memory:';
$db = new FixtureDb($dsn, getenv('KOSHOP_FIXTURE_USER') ?: null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
if (str_starts_with($dsn, 'mysql:')) $db->setAttribute(PDO::ATTR_EMULATE_PREPARES, false);
ezcDbInstance::$db = $db;
$db->exec('CREATE TEMPORARY TABLE lh_msg (id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, msg VARCHAR(80) NOT NULL, time INTEGER NOT NULL, meta_msg VARCHAR(100) NOT NULL DEFAULT \'\')');
$db->exec('CREATE INDEX fixture_chat_id ON lh_msg (chat_id)');
$insert = $db->prepare('INSERT INTO lh_msg (id, chat_id, msg, time) VALUES (?,?,?,?)');
$chats = $expected = [];
for ($c = 1; $c <= 204; ++$c) {
    $time = 555 + $c;
    $last = $c === 1 ? 2 : ($c === 2 ? 1000000 : 0);
    $chats[] = (object)['id' => $c, 'last_msg_id' => $last, 'time' => $time];
    if ($c % 11 === 0) {
        $expected[] = [$c, null, $time, 0];
        continue;
    }
    $insert->execute([$c * 2, $c, 'older-' . $c, 800]);
    $insert->execute([$c * 2 + 1, $c, 'newest-' . $c, 200]);
    // A valid cached ID remains authoritative even when a higher row exists.
    $expected[] = $c === 1 ? [1, 'older-1', 800, 4] : [$c, 'newest-' . $c, 200, 0];
}
expect(koshopChatItems($chats), $expected, 'Batch did not preserve latest-by-ID, missing messages or cached rows');
expect($db->batches, 3, '203 lookup requests should use three bounded batch queries');
expect(erLhcoreClassModelmsg::$individual, 0, 'A successful batch must not query missing messages individually');
expect(erLhcoreClassModelmsg::$cached, 1, 'Cached IDs should still be fetched together');
expect(koshopChatItems([$chats[0]]), [$expected[0]], 'Cached-only views should return the cached value');
expect($db->batches, 3, 'Cached-only views must not issue a legacy batch query');

$db->failBatch = true;
expect(koshopChatItems(array_slice($chats, 0, 12)), array_slice($expected, 0, 12), 'A failed optimized batch should retain best-effort grouped fallback behavior');
expect($db->aggregateFallbacks, 1, 'A failed optimized batch must use one grouped fallback query.');
expect(erLhcoreClassModelmsg::$individual, 0, 'A batch failure must never degrade into per-conversation queries.');
echo "PASS bounded latest-message lookup: cached, stale, missing, latest ID, chunking and batch-error fallback.\n";

$marker='{"koshopMessageKind":"text"}';
$stmt=$db->prepare('UPDATE lh_msg SET meta_msg=? WHERE chat_id=2 AND id=5');
$stmt->execute([$marker]);
$db->failBatch=false;
expect(koshopLegacyLastMessages([2])[2]->meta_msg??null,$marker,'Optimized preview batch must preserve trusted message kind');
$db->failBatch=true;
expect(koshopLegacyLastMessages([2])[2]->meta_msg??null,$marker,'Grouped fallback must preserve trusted message kind');
echo "PASS preview metadata in optimized and fallback queries.\\n";
