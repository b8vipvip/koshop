<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/conversation-flags.php';

function checkFlag(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$starred = koshopConversationFlagUpdate(array(), 'star', array('value' => true));
checkFlag($starred['value'] === true && $starred['variables']['koshop_starred'] === 1, 'Star action must persist enabled state.');
$unstarred = koshopConversationFlagUpdate($starred['variables'], 'star', array('value' => false));
checkFlag($unstarred['value'] === false && $unstarred['variables']['koshop_starred'] === 0, 'Star action must persist disabled state.');
$pinned = koshopConversationFlagUpdate($unstarred['variables'], 'pin');
checkFlag($pinned['value'] === true && $pinned['variables']['koshop_pinned'] === 1, 'Pin action without an explicit value must toggle the current state.');
checkFlag(!isset($pinned['variables']['koshop_starred']) || $pinned['variables']['koshop_starred'] === 0, 'Pinning must not alter the star flag.');

echo "PASS conversation flags: star and pin state persist independently.\\n";
