<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-query-plan.php';

function checkPlan(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$plan = koshopBuildUnreadQueryPlan(array(
    array('chat_id' => 10, 'has_read_message_id' => true, 'read_message_id' => 200, 'user_status' => 1),
    array('chat_id' => 11, 'has_read_at' => true, 'read_at' => 1700000000, 'user_status' => 1),
    array('chat_id' => 12, 'user_status' => 0),
    array('chat_id' => 13, 'user_status' => 1),
));

checkPlan(substr_count($plan['where'], '(chat_id = ?') === 3, 'Only chats with a read cursor or pending state should be included.');
checkPlan($plan['params'] === array(10, 200, 11, 1700000000, 12, 0), 'Message ID cursors must take precedence over second-resolution timestamps.');
checkPlan(strpos($plan['where'], 'id > ?') !== false, 'New chats must use stable message ID cursors.');

$empty = koshopBuildUnreadQueryPlan(array(array('chat_id' => 20, 'user_status' => 1)));
checkPlan($empty['where'] === '' && $empty['params'] === array(), 'An active chat without a read marker must not be counted as unread.');

echo "PASS unread query plan: batched ID cursor and legacy timestamp conditions are parameterized.\\n";

class erLhcoreClassModelChat {
    public static $rows;
    public static $pages = 0;

    public static function getList($params) {
        if (($params['filter']['user_status'] ?? null) !== 0) {
            throw new RuntimeException('Unread badge scan must query only chats with unread seller state.');
        }
        $rows = array_values(array_filter(self::$rows, fn($row) => (int)$row->user_status === 0));
        if (isset($params['filterlt']['id'])) {
            $rows = array_values(array_filter($rows, fn($row) => $row->id < $params['filterlt']['id']));
        }
        $rows = array_slice($rows, $params['offset'] ?? 0, $params['limit']);
        if (++self::$pages === 1) {
            // A new unread chat at the head must not repeat the previous batch's oldest chat.
            array_unshift(self::$rows, (object) ['id' => 1102, 'user_status' => 0]);
        }
        return $rows;
    }
}

$visitedChats = [];
function koshopUnreadCounts($chats) {
    global $visitedChats;
    foreach ($chats as $chat) $visitedChats[] = $chat->id;
    return array_fill(0, count($chats), 1);
}
function out($body) { return $body; }

$source = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$start = strpos($source, 'if ($action === ' . "'unread')");
$end = strpos($source, 'if ($action === ' . "'conversations')", $start);
checkPlan($start !== false && $end !== false, 'Unread action must be present.');
// Evaluate only the seller unread action, with fake chat storage and counts above.
$branch = str_replace('        out(', '        return out(', substr($source, $start, $end - $start));
$action = 'unread';
erLhcoreClassModelChat::$rows = array_map(fn($id) => (object) ['id' => $id, 'user_status' => 0], range(1101, 1));
erLhcoreClassModelChat::$rows[] = (object) ['id' => 2000, 'user_status' => 1];
$result = eval($branch);
checkPlan($result === ['ok' => true, 'count' => 1101], 'A concurrent head insert must not increase this sweep count.');
checkPlan($visitedChats === range(1101, 1) && erLhcoreClassModelChat::$pages === 3,
    'The unread action must count each original chat once in descending batches.');
echo "PASS unread action cursor amid a concurrent head insert.\n";
