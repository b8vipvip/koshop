<?php
class CapturedPublicMessagePage extends Exception {}
class erLhcoreClassModelmsg {
    public static array $rows = [];
    public static function getList(array $query): array {
        $rows = array_values(array_filter(self::$rows, function($row) use ($query) {
            if (isset($query['filter']['chat_id']) && (int)$row->chat_id !== (int)$query['filter']['chat_id']) return false;
            if (isset($query['filterlt']['id']) && (int)$row->id >= (int)$query['filterlt']['id']) return false;
            if (isset($query['filtergt']['id']) && (int)$row->id <= (int)$query['filtergt']['id']) return false;
            return true;
        }));
        $descending = str_contains($query['sort'] ?? 'id ASC', 'DESC');
        usort($rows, fn($a, $b) => $descending ? $b->id <=> $a->id : $a->id <=> $b->id);
        return array_slice($rows, 0, (int)$query['limit']);
    }
}
function enforcePublicLimit(...$args): void {}
function markBuyerRead($chat, $visibleMessageId = 0): void {
    global $buyerReadCursor;
    $buyerReadCursor = (int)$visibleMessageId;
}
function messageItem($message, $chat): array {
    return array('id' => (int)$message->id, 'chatId' => (int)$message->chat_id);
}
function pout($payload, $status = 200): never {
    throw new CapturedPublicMessagePage(json_encode(array('payload' => $payload, 'status' => $status), JSON_THROW_ON_ERROR));
}
function publicMessageCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$source = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php');
$start = strpos($source, 'if($action===\'messages\'){');
$end = strpos($source, "\ncatch(Throwable", $start);
publicMessageCheck($start !== false && $end !== false, 'Could not locate public messages endpoint.');
$branch = rtrim(substr($source, $start, $end - $start));
if (substr($branch, -1) === '}') $branch = substr($branch, 0, -1); // Remove the surrounding try block close.

for ($i = 1; $i <= 205; $i++) {
    erLhcoreClassModelmsg::$rows[] = (object) array('id' => $i, 'chat_id' => 7);
}
erLhcoreClassModelmsg::$rows[] = (object) array('id' => 500, 'chat_id' => 8);

function runPublicMessagePage(string $branch, array $query, string $method = 'GET'): array {
    global $buyerReadCursor;
    $action = 'messages';
    $id = 7;
    $c = (object) array('id' => 7);
    $sessionRateKey = 'fixture-session';
    $_GET = $query;
    $_SERVER['REQUEST_METHOD'] = $method;
    $buyerReadCursor = 0;
    try {
        eval($branch);
    } catch (CapturedPublicMessagePage $response) {
        return json_decode($response->getMessage(), true, flags: JSON_THROW_ON_ERROR) + array('readCursor' => $buyerReadCursor);
    }
    throw new RuntimeException('Public messages endpoint did not return a response.');
}

$latest = runPublicMessagePage($branch, array('limit' => 50));
$latestIds = array_column($latest['payload']['items'], 'id');
publicMessageCheck($latest['status'] === 200 && $latestIds === range(156, 205), 'Initial buyer load must return only the latest 50 messages.');
publicMessageCheck($latest['payload']['pagination']['hasOlder'] === true && $latest['payload']['pagination']['nextBeforeId'] === 156,
    'Initial buyer load must expose a stable older-page cursor.');
publicMessageCheck($latest['readCursor'] === 205, 'Buyer read state must advance only through the latest message returned.');

$older = runPublicMessagePage($branch, array('before_id' => 156, 'limit' => 50));
publicMessageCheck(array_column($older['payload']['items'], 'id') === range(106, 155), 'Older buyer history must be returned without overlap.');
publicMessageCheck($older['payload']['pagination']['hasOlder'] === true && $older['readCursor'] === 0,
    'Older-history reads must not move the buyer read cursor backwards.');

$incremental = runPublicMessagePage($branch, array('after_id' => 205, 'limit' => 100));
publicMessageCheck($incremental['payload']['items'] === array() && $incremental['payload']['pagination']['hasMore'] === false,
    'An unchanged buyer poll must return no messages.');
erLhcoreClassModelmsg::$rows[] = (object) array('id' => 206, 'chat_id' => 7);
erLhcoreClassModelmsg::$rows[] = (object) array('id' => 207, 'chat_id' => 7);
$incremental = runPublicMessagePage($branch, array('after_id' => 205, 'limit' => 100));
publicMessageCheck(array_column($incremental['payload']['items'], 'id') === array(206, 207), 'Incremental buyer polling must return only newer messages.');
publicMessageCheck($incremental['readCursor'] === 207 && $incremental['payload']['pagination']['nextAfterId'] === 207,
    'Incremental polling must advance the buyer read cursor and message ID cursor together.');

$invalid = runPublicMessagePage($branch, array('before_id' => 20, 'after_id' => 10));
publicMessageCheck($invalid['status'] === 400, 'Conflicting public history cursors must be rejected.');
$post = runPublicMessagePage($branch, array(), 'POST');
publicMessageCheck($post['status'] === 405, 'Public message history must be read-only GET.');

echo "PASS public message history: bounded initial page, older cursor, incremental polling, and monotonic read state.\\n";
