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

echo "PASS conversation filters: tabs, online/starred/closed filters, and buyer/message search.\\n";
