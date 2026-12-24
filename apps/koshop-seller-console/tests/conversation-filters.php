<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/conversation-filters.php';

function checkFilter(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$items = array(
    array('id' => 1, 'buyerName' => 'Alice', 'lastMessage' => '请问价格', 'status' => 'active', 'isOnline' => true, 'isStarred' => true, 'hasOrders' => true, 'hasProduct' => true, 'source' => 'marketing'),
    array('id' => 2, 'buyerName' => 'Bob', 'lastMessage' => '物流查询', 'status' => 'active', 'isOnline' => false, 'isStarred' => false, 'hasOrders' => false, 'hasProduct' => true, 'source' => 'storefront'),
    array('id' => 3, 'buyerName' => 'Carol', 'lastMessage' => '已结束', 'status' => 'closed', 'isOnline' => false, 'isStarred' => true, 'hasOrders' => true, 'hasProduct' => false, 'source' => 'marketing'),
);

checkFilter(count(koshopFilterConversationItems($items, 'reception', 'online')) === 1, 'Online filter must return only currently online chats.');
checkFilter(count(koshopFilterConversationItems($items, 'important', 'all')) === 2, 'Important tab must return starred chats.');
checkFilter(count(koshopFilterConversationItems($items, 'trade', 'all')) === 2, 'Trade tab must return chats with verified buyer orders.');
checkFilter(count(koshopFilterConversationItems($items, 'shop', 'all')) === 2, 'Shop tab must return chats with product context.');
checkFilter(count(koshopFilterConversationItems($items, 'marketing', 'all')) === 2, 'Marketing tab must return marketing-source chats.');
checkFilter(count(koshopFilterConversationItems($items, 'reception', 'closed')) === 1, 'Closed filter must return only closed chats.');
checkFilter(count(koshopFilterConversationItems($items, 'reception', 'all', 'alice')) === 1, 'Search must match buyer names case-insensitively.');
checkFilter(count(koshopFilterConversationItems($items, 'reception', 'all', '物流')) === 1, 'Search must match message previews.');

$sorted = koshopSortConversationItems(array(
    array('id' => 1, 'isPinned' => false, 'lastMessageTime' => 100, 'lastMessageId' => 10),
    array('id' => 2, 'isPinned' => false, 'lastMessageTime' => 100, 'lastMessageId' => 20),
    array('id' => 4, 'isPinned' => false, 'lastMessageTime' => 100, 'lastMessageId' => 0),
    array('id' => 5, 'isPinned' => false, 'lastMessageTime' => 100, 'lastMessageId' => 0),
    array('id' => 3, 'isPinned' => true, 'lastMessageTime' => 50, 'lastMessageId' => 5),
));
checkFilter(array_column($sorted, 'id') === array(3, 2, 1, 5, 4),
    'Pinned chats must lead; same-second activity must sort by message ID, then chat ID.');


echo "PASS conversation filters: tabs, online/starred/closed filters, and buyer/message search.\\n";

$sourceText=str_repeat('漢',30000);
$wide=array_fill(0,500,['lastMessage'=>$sourceText]);
$bounded=koshopBoundConversationPreviews($wide);
checkFilter(strlen(json_encode($bounded,JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR))<2*1024*1024,
    '500 large previews must not serialize more than 2 MiB of preview JSON');
checkFilter(strlen($wide[0]['lastMessage'])===strlen($sourceText),'Output cap must not alter original text');
$malformed=koshopBoundConversationPreviews([['lastMessage'=>"\xff".str_repeat('x',3000)]]);
checkFilter(!empty($malformed[0]['lastMessageUnavailable'])&&preg_match('//u',$malformed[0]['lastMessage'])===1,
    'Malformed oversized prefix returns an explicit unavailable preview, not invalid UTF-8');
echo "PASS bounded 500-row preview projection and invalid prefix.\n";
