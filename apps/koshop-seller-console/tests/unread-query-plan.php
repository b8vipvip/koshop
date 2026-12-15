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
