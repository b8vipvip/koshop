<?php
require_once __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/message-page-request.php';
class CapturedMessagePage extends Exception {}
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
function koshopSellerRequireCurrentReadChat($id,$operatorId){return (object)['id'=>$id];}
function koshopMessageItem($message, $chat): array {
    return array('id' => (int)$message->id, 'chatId' => (int)$message->chat_id, 'content' => (string)$message->content);
}
function out($payload,$status=null): void {
    if($status!==null)http_response_code($status);
    throw new CapturedMessagePage(json_encode($payload, JSON_THROW_ON_ERROR));
}
function messagePageCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
function runMessagePage(string $source, array $query, string $method = 'GET'): array {
    $action = 'messages';
    $id = 7;$operatorId=1;
    $c = (object)array('id' => 7);
    $_GET = $query;
    $_SERVER['REQUEST_METHOD'] = $method;
    http_response_code(200);
    try {
        eval($source);
    } catch (CapturedMessagePage $result) {
        return array('data' => json_decode($result->getMessage(), true, flags: JSON_THROW_ON_ERROR), 'status' => http_response_code());
    }
    throw new RuntimeException('Messages endpoint did not return a response.');
}

$apiPath = __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php';
$api = file_get_contents($apiPath);
$start = strpos($api, "    if (\$action === 'messages') {");
$end = strpos($api, "    if (\$action === 'read') {", $start);
messagePageCheck($start !== false && $end !== false, 'Could not locate the messages endpoint.');
$source = substr($api, $start, $end - $start);
messagePageCheck(strpos($source, 'koshopAutoAcceptChat') === false, 'GET messages must not auto-accept a queued chat.');
messagePageCheck(strpos($source, 'koshopMarkSellerRead') === false, 'GET messages must not mutate unread state.');

for ($i = 1; $i <= 205; $i++) {
    erLhcoreClassModelmsg::$rows[] = (object)array('id' => $i, 'chat_id' => 7, 'content' => 'message-' . $i);
}
erLhcoreClassModelmsg::$rows[] = (object)array('id' => 500, 'chat_id' => 8, 'content' => 'other-chat');

$latest = runMessagePage($source, array('limit' => 50));
$latestIds = array_column($latest['data']['items'], 'id');
messagePageCheck($latest['status'] === 200, 'Initial latest page must succeed.');
messagePageCheck($latestIds === range(156, 205), 'Initial load must return the latest 50 messages in ascending display order.');
messagePageCheck($latest['data']['pagination']['hasOlder'] === true, 'Initial page must advertise older history.');
messagePageCheck($latest['data']['pagination']['nextBeforeId'] === 156, 'Initial page must return the older-page cursor.');
messagePageCheck($latest['data']['pagination']['nextAfterId'] === 205, 'Initial page must return the incremental poll cursor.');

$older = runMessagePage($source, array('before_id' => 156, 'limit' => 50));
$olderIds = array_column($older['data']['items'], 'id');
messagePageCheck($olderIds === range(106, 155), 'Older page must return the immediately preceding 50 messages.');
messagePageCheck($older['data']['pagination']['nextBeforeId'] === 106, 'Older page must advance the older cursor without overlap.');

$incremental = runMessagePage($source, array('after_id' => 205, 'limit' => 100));
messagePageCheck($incremental['data']['items'] === array(), 'Incremental poll must not reload existing messages.');
erLhcoreClassModelmsg::$rows[] = (object)array('id' => 206, 'chat_id' => 7, 'content' => 'message-206');
erLhcoreClassModelmsg::$rows[] = (object)array('id' => 207, 'chat_id' => 7, 'content' => 'message-207');
$incremental = runMessagePage($source, array('after_id' => 205, 'limit' => 100));
messagePageCheck(array_column($incremental['data']['items'], 'id') === array(206, 207), 'Incremental poll must return only new messages.');
messagePageCheck($incremental['data']['pagination']['nextAfterId'] === 207, 'Incremental poll must advance the message cursor.');

$bounded = runMessagePage($source, array('after_id' => 0, 'limit' => 100));
messagePageCheck(count($bounded['data']['items']) === 100 && $bounded['data']['pagination']['hasMore'] === true, 'Incremental catch-up must remain bounded and report more pages.');
messagePageCheck($bounded['data']['pagination']['nextAfterId'] === 100, 'Bounded catch-up must return a resumable cursor.');

$invalid = runMessagePage($source, array('before_id' => 20, 'after_id' => 10));
messagePageCheck($invalid['status'] === 400 && $invalid['data']['ok'] === false, 'Conflicting cursors must be rejected.');
$post = runMessagePage($source, array('limit' => 50), 'POST');
messagePageCheck($post['status'] === 405 && $post['data']['ok'] === false, 'Read-only history must reject POST requests.');

echo "PASS message history: latest page, older cursor, incremental polling, bounded catch-up, and read-only GET.\n";
