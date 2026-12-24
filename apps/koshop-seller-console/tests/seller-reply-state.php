<?php
function sellerReplyCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
function koshopChatVariables($chat): array { return $chat->vars; }
function koshopSafeProp($chat, $key, $default) { return $chat->$key ?? $default; }
function koshopSaveChatVariables($chat, $vars, $columns=array()): void {
    if (!empty($GLOBALS['sellerReplyReadFailure'])) throw new RuntimeException('PRIVATE_REPLY_READ_FIXTURE');
    $chat->vars = $vars; $chat->chat_variables=json_encode($vars); $chat->updateThis();
}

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
        public function updateThis(): void {
            if (!empty($GLOBALS['sellerReplyStateFailure'])) throw new RuntimeException('PRIVATE_REPLY_STATE_FIXTURE');
            $this->updates++;
        }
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

// Execute the actual shared reply persistence helper and capture error_log.
$log=tempnam(sys_get_temp_dir(),'koshop-reply-log-');
$previousLog=ini_get('error_log');
try {
    ini_set('error_log',$log);
    foreach (array('sellerReplyStateFailure'=>'PRIVATE_REPLY_STATE_FIXTURE','sellerReplyReadFailure'=>'PRIVATE_REPLY_READ_FIXTURE') as $fault=>$marker) {
        $GLOBALS[$fault]=true;
        [$chat,$message]=sellerReplyFixture(911,1700000011);
        $caught=false;
        try { koshopPersistSellerReply($chat,$message,'text',true); }
        catch (RuntimeException $e) { $caught=$e->getMessage()===$marker; }
        finally { $GLOBALS[$fault]=false; }
        sellerReplyCheck($caught,'Strict persistence must continue propagating the original failure');
    }
    $diagnostics=file_get_contents($log);
    sellerReplyCheck(strpos($diagnostics,'Failed to persist seller text reply chat state')!==false&&
        strpos($diagnostics,'Failed to advance seller read cursor after text reply')!==false,
        'Operator diagnostics must retain exact failed stage and reply kind');
    sellerReplyCheck(strpos($diagnostics,'PRIVATE_REPLY_')===false,
        'Persistence diagnostics must never contain raw exception details');
} finally {
    ini_set('error_log',$previousLog);
    unlink($log);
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

function koshopBuyerName($c) { return 'Fixture buyer'; }
function koshopBuyerAvatar($c) { return ''; }
function out($payload, $status=200) { $GLOBALS['sellerContextPayload']=$payload; }
require_once dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/chat-content-url.php';
$projectionStart=strpos($source,'function koshopSellerConversationContext(');
if($projectionStart!==false){
    $projectionEnd=strpos($source,"\nfunction ",$projectionStart+1);
    sellerReplyCheck($projectionEnd!==false,'Seller conversation projection helper must be bounded');
    eval(substr($source,$projectionStart,$projectionEnd-$projectionStart));
}
$conversationStart=strpos($source,"if (\$action === 'conversation')");
$conversationEnd=strpos($source,"if (\$action === 'upload'",$conversationStart+1);
sellerReplyCheck($conversationStart!==false && $conversationEnd!==false,'Actual conversation route must exist');
$conversationBranch=substr($source,$conversationStart,$conversationEnd-$conversationStart);
function projectedConversation($branch,$vars,$hash) {
    $action='conversation'; $id=17;
    $c=(object)array('id'=>$id,'hash'=>$hash,'status'=>1,'vars'=>$vars);
    eval($branch);
    return $GLOBALS['sellerContextPayload']['conversation'];
}
$fixtureHash='synthetic-buyer-session-bearer-value';
$registered=projectedConversation($conversationBranch,array(
    'koshop_user_id'=>'9007199254740993','koshop_identity_verified'=>'1','koshop_guest_order_ids'=>array('guest-ignored'),
    'koshop_buyer_name'=>'Fixture buyer','koshop_last_product_title'=>'Fixture product',
    'koshop_browser_id'=>'private-browser-marker','arbitrary_token'=>'private-upstream-token',
    'nested_unknown'=>array('session'=>$fixtureHash)
),$fixtureHash);
sellerReplyCheck($registered['buyerId']==='chat:17','Seller identifier must be a conversation alias, not the buyer bearer credential.');
sellerReplyCheck(strpos(json_encode($registered),$fixtureHash)===false && strpos(json_encode($registered),'private-browser-marker')===false
    && strpos(json_encode($registered),'private-upstream-token')===false,'Conversation route must not disclose raw bearer or arbitrary context.');
sellerReplyCheck($registered['context']['koshop_user_id']==='9007199254740993' && $registered['context']['koshop_identity_verified']===1
    && $registered['context']['koshop_guest_order_ids']===array(),'Retain exact verified registered scope only.');
sellerReplyCheck($registered['context']['koshop_last_product_title']==='Fixture product','Approved display fields remain available.');
$guest=projectedConversation($conversationBranch,array('koshop_user_id'=>'','koshop_guest_order_ids'=>array('KS-202',123,$fixtureHash,array('bad'))),$fixtureHash);
sellerReplyCheck($guest['context']['koshop_guest_order_ids']===array('KS-202','123'),'Preserve canonical guest proofs only, never session bearer.');
$invalid=projectedConversation($conversationBranch,array('koshop_user_id'=>array('bad'),'koshop_identity_verified'=>1,'koshop_guest_order_ids'=>array('KS-202')),$fixtureHash);
sellerReplyCheck($invalid['context']['koshop_user_id']==='invalid' && $invalid['context']['koshop_identity_verified']===0
    && $invalid['context']['koshop_guest_order_ids']===array(),'Malformed registered identity cannot acquire a guest scope.');
$mapGuest=projectedConversation($conversationBranch,array('koshop_user_id'=>'','koshop_guest_order_ids'=>array('key'=>'KS-202')),$fixtureHash);
sellerReplyCheck($mapGuest['context']['koshop_guest_order_ids']===array(),'Associative guest proof cannot turn into an authorized list.');
echo "PASS seller conversation exposes least-privilege context, not buyer session credentials.\n";

$urls=projectedConversation($conversationBranch,array('koshop_user_id'=>'42','koshop_identity_verified'=>1,
    'koshop_buyer_avatar'=>'/\\external.invalid/avatar','koshop_last_product_cover'=>'/uploads/cover.png',
    'koshop_last_product_url'=>'https://user:pass@external.invalid/product'),$fixtureHash);
sellerReplyCheck($urls['context']['koshop_buyer_avatar']===''&&$urls['context']['koshop_last_product_cover']==='/uploads/cover.png'
    &&$urls['context']['koshop_last_product_url']==='','Seller context must preserve valid display URLs and omit unsafe URL values.');
echo "PASS seller context display URLs." . PHP_EOL;
