<?php
function sellerCursorCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
function koshopChatVariables($chat): array { return $chat->vars; }
function koshopSafeProp($chat, $key, $default) { return $chat->$key ?? $default; }
function koshopSaveChatVariables($chat, $vars, $columns=array()): void { $chat->vars = $vars; $chat->chat_variables=json_encode($vars); $chat->updateThis(); }

$source = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$start = strpos($source, 'function koshopMarkSellerRead(');
$end = strpos($source, "\nfunction ", $start + 1);
sellerCursorCheck($start !== false && $end !== false, 'Seller read cursor helper must exist.');
eval(substr($source, $start, $end - $start));

$chat = new class {
    public int $last_msg_id = 901;
    public int $user_status = 0;
    public array $vars = array('unrelated' => 'preserved');
    public string $chat_variables = '{"unrelated":"preserved"}';
    public int $updates = 0;
    public function updateThis(): void { $this->updates++; }
};
koshopMarkSellerRead($chat);
sellerCursorCheck($chat->user_status === 1, 'Seller reply must retain the read status.');
sellerCursorCheck(($chat->vars['koshop_seller_read_message_id'] ?? 0) === 901,
    'Seller read cursor must advance through the newly sent seller message.');
sellerCursorCheck(($chat->vars['koshop_seller_read_at'] ?? 0) > 0, 'Legacy timestamp cursor must also advance.');
sellerCursorCheck(($chat->vars['unrelated'] ?? null) === 'preserved', 'Unrelated chat variables must remain intact.');

$chat->user_status=0;
koshopMarkSellerRead($chat, 800, false);
sellerCursorCheck($chat->vars['koshop_seller_read_message_id'] === 901 && $chat->user_status === 0,
    'Late visible cursor must not regress or mark newer messages read.');

$sendStart = strpos($source, "if (\$action === 'messages' && \$_SERVER['REQUEST_METHOD'] === 'POST')");
$sendEnd = strpos($source, 'if ($action === ' . "'messages')", $sendStart + 1);
sellerCursorCheck($sendStart !== false && $sendEnd !== false, 'Seller send action must exist.');
$sendBranch = substr($source, $sendStart, $sendEnd - $sendStart);
sellerCursorCheck(strpos($sendBranch, 'koshopPersistSellerReply($c, $m, \'text\', true)') !== false,
    'The seller text-send action must use the shared reply-state helper.');
$replyStart = strpos($source, 'function koshopPersistSellerReply(');
$replyEnd = strpos($source, "\nfunction ", $replyStart + 1);
sellerCursorCheck($replyStart !== false && $replyEnd !== false, 'Shared seller reply-state helper must exist.');
$replyHelper = substr($source, $replyStart, $replyEnd - $replyStart);
sellerCursorCheck(strpos($replyHelper, 'Failed to persist seller ') !== false,
    'Seller chat state persistence failures must be logged.');
sellerCursorCheck(strpos($replyHelper, 'Failed to advance seller read cursor after ') !== false,
    'Seller read cursor failures must be logged.');

echo "PASS seller send advances both message-ID and timestamp read cursors.\n";
