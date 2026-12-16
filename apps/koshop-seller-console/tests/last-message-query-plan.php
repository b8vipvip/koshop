<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/last-message-query-plan.php';

function lastMessagePlanCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$plan = koshopBuildFallbackLastMessageQueryPlan(array(10, 0, '12', 10, -1, 'bad'));
lastMessagePlanCheck($plan['params'] === array(10, 12), 'Fallback chat IDs must be positive, integer, and deduplicated.');
lastMessagePlanCheck(substr_count($plan['sql'], '?') === 2, 'Fallback lookup must bind one ID per chat.');
lastMessagePlanCheck(strpos($plan['sql'], 'MAX(id)') !== false && strpos($plan['sql'], 'GROUP BY chat_id') !== false,
    'Fallback lookup must select one latest message per chat in a single grouped query.');
lastMessagePlanCheck(strpos($plan['sql'], 'latest.latest_id = m.id') !== false, 'The grouped query must hydrate full latest message rows.');
$empty = koshopBuildFallbackLastMessageQueryPlan(array(0, -1, 'bad'));
lastMessagePlanCheck($empty === array('sql' => '', 'params' => array()), 'An empty fallback set must not issue a database query.');

echo "PASS legacy last-message fallback: one parameterized grouped query per candidate batch.\\n";
