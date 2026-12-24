<?php
function sellerReplyCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
function koshopChatVariables($chat): array { return $chat->vars; }
function koshopSafeProp($chat, $key, $default) { return $chat->$key ?? $default; }
function koshopSaveChatVariables($chat, $vars, $columns=array()): void { $chat->vars = $vars; $chat->chat_variables=json_encode($vars); $chat->updateThis(); }

$apiPath = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php';
$source = file_get_contents($apiPath);
foreach (array('koshopMarkSellerRead', 'koshopPersistSellerReply') as $function) {
    $start = strpos($source, 'function ' . $function . '(');
    $end = strpos($source, "\nfunction ", $start + 1);
    sellerReplyCheck($start !== false && $end !== false, $function . ' helper must exist.');
    eval(substr($source, $start, $end - $start));
}

function sellerReplyFixture(int $id, int $time): array {
    $chat = new class {
        public int $id = 44;
        public int $last_msg_id = 0;
        public int $last_op_msg_time = 0;
        public int $time = 0;
        public int $user_status = 0;
        public array $vars = array('keep' => 'me');
        public string $chat_variables = '{"keep":"me"}';
        public int $updates = 0;
        public function updateThis(): void { $this->updates++; }
    };
    $message = (object)array('id' => $id, 'time' => $time);
    return array($chat, $message);
}

foreach (array('text', 'media', 'card') as $kind) {
    [$chat, $message] = sellerReplyFixture(900 + strlen($kind), 1700000000 + strlen($kind));
    koshopPersistSellerReply($chat, $message, $kind);
    sellerReplyCheck($chat->last_msg_id === $message->id, $kind . ' reply must update last_msg_id.');
    sellerReplyCheck($chat->last_op_msg_time === $message->time, $kind . ' reply must update last operator message time.');
    sellerReplyCheck($chat->time === $message->time, $kind . ' reply must update conversation activity time.');
    sellerReplyCheck($chat->user_status === 1, $kind . ' reply must mark seller status as read.');
    sellerReplyCheck(($chat->vars['koshop_seller_read_message_id'] ?? 0) === $message->id,
        $kind . ' reply must advance the stable message-ID read cursor.');
    sellerReplyCheck(($chat->vars['koshop_seller_read_at'] ?? 0) >= $message->time,
        $kind . ' reply must advance the legacy timestamp cursor through the sent message.');
    sellerReplyCheck(($chat->vars['keep'] ?? null) === 'me', $kind . ' reply must preserve unrelated chat variables.');
}

$uploadStart = strpos($source, "if (\$action === 'upload' && \$_SERVER['REQUEST_METHOD'] === 'POST')");
$cardsStart = strpos($source, "if (\$action === 'cards' && \$_SERVER['REQUEST_METHOD'] === 'POST')");
$textStart = strpos($source, "if (\$action === 'messages' && \$_SERVER['REQUEST_METHOD'] === 'POST')");
$getStart = strpos($source, "if (\$action === 'messages')", $textStart + 1);
sellerReplyCheck($uploadStart !== false && $cardsStart !== false && $textStart !== false && $getStart !== false,
    'All seller reply endpoints must exist.');
$upload = substr($source, $uploadStart, $cardsStart - $uploadStart);
$cards = substr($source, $cardsStart, $textStart - $cardsStart);
$textSend = substr($source, $textStart, $getStart - $textStart);
foreach (array('upload' => $upload, 'card' => $cards, 'text' => $textSend) as $kind => $branch) {
    sellerReplyCheck(strpos($branch, 'koshopAutoAcceptChat($c, $sellerName, $operatorId)') !== false,
        $kind . ' send must auto-accept a queued conversation consistently.');
    sellerReplyCheck(strpos($branch, 'koshopPersistSellerReply($c, $m') !== false,
        $kind . ' send must persist last-message and unread state through the shared helper.');
    sellerReplyCheck(strpos($branch, 'koshopRequireIdempotencyKey') !== false,
        $kind . ' send must require a stable client idempotency key.');
    sellerReplyCheck(strpos($branch, 'koshopExecuteIdempotentSellerReply') !== false,
        $kind . ' send must persist its message and replay response transactionally.');
    sellerReplyCheck(strpos($branch, $kind === 'card' ? 'koshopSellerReplyAuthorizer($c, $operatorId, $orderProof)' : 'koshopSellerReplyAuthorizer($c, $operatorId)') !== false,
        $kind . ' send must recheck current ownership within the transaction, including replay.');
    sellerReplyCheck(strpos($branch, 'koshopPersistSellerReply($c, $m,') !== false && strpos($branch, ', true)') !== false,
        $kind . ' send must roll back the message if activity or read-cursor persistence fails.');
}

sellerReplyCheck(strpos($cards, 'koshopSellerOrderProofForCard($b)') !== false &&
    strpos($cards, "unset(\$b['koshopOrderAuthorization'])") !== false,
    'Card send must derive locked order authorization and exclude proof from message data.');

echo "PASS text, media and card replies share activity, acceptance and unread cursor updates.\n";
