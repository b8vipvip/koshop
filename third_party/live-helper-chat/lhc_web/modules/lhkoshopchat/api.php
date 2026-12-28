<?php
header('Content-Type: application/json; charset=utf-8'); require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/media-upload-reconciliation.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/media-upload-validation.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/unread-query-plan.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/unread-cache.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/conversation-filters.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/conversation-flags.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/chat-content-url.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/message-page-request.php';
header('Cache-Control: no-store');

require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/auth.php';
require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/json-response.php';
require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/operator-access.php';
$expected = getenv('KOSHOP_CHAT_API_TOKEN');
$auth = isset($_SERVER['HTTP_AUTHORIZATION']) && is_string($_SERVER['HTTP_AUTHORIZATION'])
    ? $_SERVER['HTTP_AUTHORIZATION']
    : '';
$authError = koshopChatApiAuthError($expected, $auth);
if ($authError !== null) {
    http_response_code($authError['status']);
    echo json_encode(array('ok' => false, 'message' => $authError['message']), JSON_UNESCAPED_UNICODE);
    exit;
}

/** Reject unknown or wrong-method actions before operator/ORM access.
 * The shared API-token check above remains the first admission boundary.
 */
function koshopSellerRouteAdmission($params,$method) {
    if (!is_array($params)) return array('ok'=>false,'status'=>404);
    $container=$params['user_parameters_unordered']??array();
    if (!is_array($container)) return array('ok'=>false,'status'=>404);
    $action=$container['action']??null;
    // LHC populates declared unordered URL parameters even when absent.
    if ($action===null||$action===false||$action==='') $action='conversations';
    $allowed=array(
        'health'=>array('GET','HEAD'), 'unread'=>array('GET'), 'conversations'=>array('GET'),
        'conversation'=>array('GET'), 'send-status'=>array('GET'), 'messages'=>array('GET','POST'),
        'upload'=>array('POST'), 'cards'=>array('POST'), 'read'=>array('POST'),
        'star'=>array('POST'), 'pin'=>array('POST')
    );
    if (!is_string($action)||!isset($allowed[$action])) return array('ok'=>false,'status'=>404);
    if (!in_array($method,$allowed[$action],true)) return array('ok'=>false,'status'=>405,'allow'=>implode(', ',$allowed[$action]));
    return array('ok'=>true,'action'=>$action);
}
$routeAdmission=koshopSellerRouteAdmission($Params,$_SERVER['REQUEST_METHOD']??'GET');
if (!$routeAdmission['ok']) {
    if ($routeAdmission['status']===405) header('Allow: '.$routeAdmission['allow']);
    out(array('ok'=>false,'message'=>$routeAdmission['status']===405?'请求方法不支持':'接口不存在'),$routeAdmission['status']);
}
$action=$routeAdmission['action'];
// List/health actions have no chat target. Every chat-bound action must
// identify the exact positive ID before the ORM is reachable.
$id = in_array($action,array('health','unread','conversations'),true)?0:koshopMessagePageInteger($Params['user_parameters_unordered']['id']??null);

function koshopBeijingDate($timestamp, $format = 'm-d H:i') {
    $dt = new DateTime('@' . (int)$timestamp);
    $dt->setTimezone(new DateTimeZone('Asia/Shanghai'));
    return $dt->format($format);
}

function out($v, $status = 200) {
    $response=koshopEncodeJsonResponse($v,$status);
    http_response_code($response['status']);
    echo $response['body'];
    exit;
}

$operatorId = koshopOperatorIdFromRequest();
if ($action !== 'health' && $operatorId <= 0) {
    out(array('ok' => false, 'message' => '客服操作员身份未配置或未授权'), 403);
}

if ($action === 'health') {
    out(array('ok' => true, 'service' => 'koshopchat-api'));
}

if ($id === null) out(array('ok'=>false,'message'=>'会话不存在'),404);

function body($maxBytes=16777216) {
    // Independent of the BFF's configurable JSON limit (up to 16 MiB).
    $raw=file_get_contents('php://input',false,null,0,$maxBytes+1);
    if (!is_string($raw)) out(array('ok'=>false,'message'=>'无法读取请求内容'),400);
    if (strlen($raw)>$maxBytes) out(array('ok'=>false,'message'=>'请求内容过大'),413);
    if (trim($raw)==='') return array();
    $data=json_decode($raw,true,512,JSON_BIGINT_AS_STRING);
    if (json_last_error()!==JSON_ERROR_NONE||!is_array($data)||ltrim($raw)[0]!=='{')
        out(array('ok'=>false,'message'=>'请求内容必须为有效的 JSON 对象'),400);
    // JSON_BIGINT_AS_STRING is for native database IDs, not client request
    // tokens. Do not let an unquoted uint64 number become a valid token.
    if (is_string($data['requestId']??null)&&preg_match('/^[0-9]{19,}$/D',$data['requestId'])===1) {
        $original=json_decode($raw,true);
        if (!is_string($original['requestId']??null)) out(array('ok'=>false,'message'=>'发送请求 ID 必须为字符串'),400);
    }
    return $data;
}

function koshopSafeProp($obj, $name, $default = '') {
    try {
        return isset($obj->$name) ? $obj->$name : $default;
    } catch (Throwable $e) {
        return $default;
    }
}

function koshopChatVariables($c) {
    $raw = (string)koshopSafeProp($c, 'chat_variables', '');
    $rawDecoded = $raw === '' ? array() : json_decode($raw, true);
    $rawValid = is_array($rawDecoded) && ($raw === '' || substr(ltrim($raw),0,1)==='{');
    $current = $rawValid ? $rawDecoded : array();
    $identifier = (string)koshopSafeProp($c, 'identifier', '');
    $legacy = array();
    $legacyValid = true;
    if (strpos($identifier, 'koshop:') === 0) {
        $decoded = base64_decode(substr($identifier, 7), true);
        $value = $decoded === false ? null : json_decode($decoded, true);
        $legacyValid = is_array($value) && substr(ltrim((string)$decoded),0,1)==='{';
        if ($legacyValid) $legacy = $value;
    }
    // An identifier is a creation-time identity snapshot, not a mutable
    // cursor/flag store. In particular SQL unread aggregation reads only
    // chat_variables: the PHP fallback must use the same authority.
    foreach (array('koshop_seller_read_message_id','koshop_seller_read_at',
        'koshop_buyer_read_message_id','koshop_buyer_read_at','koshop_starred',
        'koshop_pinned','koshop_order_count') as $key) unset($legacy[$key]);
    $v = array_merge($legacy, $current);

    $canonical = static function($value) {
        if ($value === null || $value === '') return '';
        return (is_string($value)||is_int($value)) && preg_match('/^[1-9][0-9]*$/D',(string)$value)===1 ? (string)$value : null;
    };
    $currentId=$canonical($current['koshop_user_id']??null);
    $legacyId=$canonical($legacy['koshop_user_id']??null);
    $conflict=!$rawValid||!$legacyValid||$currentId===null||$legacyId===null
        || ($currentId!==''&&$legacyId!==''&&!hash_equals($currentId,$legacyId));
    if (!$conflict && $currentId==='' && $legacyId!=='') {
        // Legacy-only identity remains usable; an explicit current
        // verification bit (including 0) still takes precedence.
        $v['koshop_user_id']=$legacyId;
    }
    if ($conflict) {
        // Retain display/context metadata but do not allow the BFF to turn
        // disagreement into registered or guest-order authorization.
        $v['koshop_identity_verified']=0;
        $v['koshop_guest_order_ids']=array();
    }
    return $v;
}

/**
 * The public buyer session hash is a bearer credential, not a seller-facing
 * identifier. Keep only the display fields and proof required by BFF order
 * scope; never expose raw LHC variables or the buyer's browser identifier.
 */
function koshopSellerConversationContext($c) {
    $vars = koshopChatVariables($c);
    $context = array();
    $hash = (string)koshopSafeProp($c, 'hash', '');
    foreach (array('koshop_buyer_name', 'koshop_buyer_avatar', 'koshop_source',
        'koshop_last_product_id', 'koshop_last_product_title', 'koshop_last_product_price',
        'koshop_last_product_cover', 'koshop_last_product_url', 'koshop_order_count') as $key) {
        $value = $vars[$key] ?? null;
        if (in_array($key, array('koshop_buyer_avatar','koshop_last_product_cover','koshop_last_product_url'), true)) {
            if (is_string($value) && ($hash === '' || $value !== $hash)) $context[$key] = koshopChatSafeContentURL($value);
            continue;
        }
        if ((is_string($value) && strlen($value) <= 4096 && ($hash === '' || $value !== $hash))
            || is_int($value) || (is_float($value) && is_finite($value))) {
            $context[$key] = $value;
        }
    }
    $raw = $vars['koshop_user_id'] ?? null;
    $context['koshop_identity_verified'] = 0;
    $context['koshop_guest_order_ids'] = array();
    if ($raw === null || $raw === '') {
        $context['koshop_user_id'] = '';
        $ids = $vars['koshop_guest_order_ids'] ?? null;
        if (is_array($ids) && array_is_list($ids)) {
            foreach ($ids as $value) {
                if ((is_string($value) || is_int($value)) && (string)$value !== ''
                    && strlen((string)$value) <= 128 && ($hash === '' || (string)$value !== $hash)) {
                    $context['koshop_guest_order_ids'][] = (string)$value;
                }
            }
        }
    } elseif ((is_string($raw) || is_int($raw)) && preg_match('/^[1-9][0-9]*$/D', (string)$raw) === 1 && ($hash === '' || (string)$raw !== $hash)) {
        $context['koshop_user_id'] = (string)$raw;
        if (in_array($vars['koshop_identity_verified'] ?? null, array(1, '1'), true)) {
            $context['koshop_identity_verified'] = 1;
        }
    } else {
        // A malformed non-guest identity must remain denied, not become a
        // guest with unrelated order IDs after sanitization.
        $context['koshop_user_id'] = 'invalid';
    }
    return $context;
}

function koshopBuyerName($c) {
    $v = koshopChatVariables($c);
    $name = trim((string)($v['koshop_buyer_name'] ?? ''));
    if ($name !== '') return $name;

    $nick = trim((string)koshopSafeProp($c, 'nick', ''));
    return $nick !== '' ? $nick : ('访客 ' . (int)$c->id);
}

function koshopBuyerAvatar($c) {
    $v = koshopChatVariables($c);
    return koshopChatSafeContentURL($v['koshop_buyer_avatar'] ?? '');
}

function koshopMessageSender($m) {
    $uid = (int)koshopSafeProp($m, 'user_id', 0);
    $supportName = trim((string)koshopSafeProp($m, 'name_support', ''));

    if ($uid > 0) return 'seller';
    if ($supportName !== '') return 'seller';

    return 'buyer';
}

/*
 * 关键修复：
 * Live Helper Chat 访客页面出现
 * “You are number X in the queue. Please wait...”
 * 是因为 chat 仍是 Pending 状态。
 *
 * 卖家后台打开/读取/发送消息时，自动把会话切换为 Active。
 */
function koshopAutoAcceptChat($c, $sellerName = 'admin', $operatorId = 0) {
    // Every caller has a fresh, locked chat in the send/read transaction.
    // Failure to persist acceptance must abort that transaction before any
    // message or read acknowledgement can be committed.
    $db=ezcDbInstance::get();
    $chatId=koshopOperatorNonNegativeId($c->id??null);
    $operator=koshopOperatorNonNegativeId($operatorId);
    $status=koshopOperatorNonNegativeId($c->status??null);
    $owner=koshopOperatorNonNegativeId($c->user_id??null);
    $informed=koshopOperatorNonNegativeId($c->support_informed??null);
    if(!$db->inTransaction()||!$chatId||!$operator||$status===null||$owner===null||$informed===null)
        throw new KoshopIdempotencyException(503,'接待状态暂不可用，请稍后重试。');
    $expectedStatus=$status===0?1:$status;
    $expectedOwner=$owner===0?$operator:$owner;
    $columns=array();
    if($status!==$expectedStatus){$c->status=$expectedStatus;$columns[]='status';}
    if($owner!==$expectedOwner){
        $c->user_id=$expectedOwner;
        // Native LHC's user is a virtual model property, not a name column.
        // Forget a cached old owner without replacing the model with text.
        unset($c->user);
        $columns[]='user_id';
    }
    if($informed!==1){$c->support_informed=1;$columns[]='support_informed';}
    if(!$columns)return;
    try {
        // Do not fall back to a broad save or silently discard storage errors.
        // Native updateThis is void, so confirm the actual selected columns
        // from the same PDO transaction before continuing.
        if($c->updateThis(array('update'=>$columns))===false)
            throw new RuntimeException('Could not update accepted chat');
        $stmt=$db->prepare('SELECT status,user_id,support_informed FROM lh_chat WHERE id=? LIMIT 1');
        if(!$stmt||$stmt->execute(array($chatId))!==true)throw new RuntimeException('Could not verify accepted chat');
        $row=$stmt->fetch(PDO::FETCH_ASSOC);
        if(!is_array($row)||($stmt->errorCode()!==null&&$stmt->errorCode()!=='00000')
            ||koshopOperatorNonNegativeId($row['status']??null)!==$expectedStatus
            ||koshopOperatorNonNegativeId($row['user_id']??null)!==$expectedOwner
            ||koshopOperatorNonNegativeId($row['support_informed']??null)!==1)
            throw new RuntimeException('Accepted chat state not persisted');
    }catch(Throwable $e){
        error_log('[koshopchat] Could not persist or verify seller chat acceptance');
        throw new KoshopIdempotencyException(503,'接待状态暂不可用，请稍后重试。');
    }
}

/** Confirm the selected native chat projection from the very same locked
 * transaction. The native ORM updateThis() is void; a silent or partial
 * database write is not a successful send/read acknowledgement. */
function koshopConfirmSellerChatState($c,$columns){
    $allowed=array('last_msg_id','last_op_msg_time','time','user_status','chat_variables','has_unread_messages','has_unread_op_messages');
    $db=ezcDbInstance::get();
    $chatId=koshopOperatorNonNegativeId($c->id??null);
    if(!$chatId||!$db->inTransaction()||!$columns||array_diff($columns,$allowed))
        throw new KoshopIdempotencyException(503,'客服会话状态暂不可用，请稍后重试。');
    try {
        $stmt=$db->prepare('SELECT '.implode(',',$columns).' FROM lh_chat WHERE id=? LIMIT 1');
        if(!$stmt||$stmt->execute(array($chatId))!==true)
            throw new RuntimeException('Could not verify seller chat projection');
        $row=$stmt->fetch(PDO::FETCH_ASSOC);
        if(!is_array($row)||($stmt->errorCode()!==null&&$stmt->errorCode()!=='00000'))
            throw new RuntimeException('Could not fetch seller chat projection');
    }catch(Throwable $e){
        error_log('[koshopchat] Could not verify current seller chat projection');
        throw new KoshopIdempotencyException(503,'客服会话状态暂不可用，请稍后重试。');
    }
    foreach($columns as $column){
        $expected=$c->$column??null;
        if(!array_key_exists($column,$row))
            throw new KoshopIdempotencyException(503,'客服会话状态暂不可用，请稍后重试。');
        if($column==='chat_variables'){
            $same=$expected===null?$row[$column]===null:
                (is_string($expected)&&is_string($row[$column])&&hash_equals($expected,$row[$column]));
        }else{
            $expectedId=koshopOperatorNonNegativeId($expected);
            $same=$expectedId!==null&&koshopOperatorNonNegativeId($row[$column])===$expectedId;
        }
        if(!$same)throw new KoshopIdempotencyException(503,'客服会话状态尚未确认，请稍后重试。');
    }
}
function koshopSaveChatVariables($c, $vars, $columns = array('chat_variables')) { $c->chat_variables=json_encode($vars,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR); $c->updateThis(array('update'=>$columns)); }
function koshopMarkSellerRead($c, $visibleId = null, $markAll = true) {
    // The caller has locked and refreshed the chat. Work with its current raw
    // variables, not legacy identifier snapshots, and never regress a cursor.
    $raw = koshopSafeProp($c, 'chat_variables', '');
    $v = ($raw === null || $raw === '') ? array() : json_decode((string)$raw, true);
    if (!is_array($v)) throw new RuntimeException('Seller read conversation variables are invalid');
    $lastId = $visibleId === null ? (int)koshopSafeProp($c,'last_msg_id',0) : (int)$visibleId;
    if (!$markAll && $lastId > 0 && (int)($v['koshop_seller_read_message_id'] ?? 0) >= $lastId) return;
    $v['koshop_seller_read_at'] = max((int)($v['koshop_seller_read_at'] ?? 0), time());
    if ($lastId > 0) $v['koshop_seller_read_message_id'] = max((int)($v['koshop_seller_read_message_id'] ?? 0), $lastId);
    $columns = array('chat_variables');
    if ($markAll) { $c->user_status = 1; $columns[]='user_status'; }
    koshopSaveChatVariables($c,$v,$columns);
    try { koshopInvalidateUnreadTotalCache(ezcDbInstance::get()); }
    catch(Throwable $e) { error_log('[koshopchat] Failed to invalidate unread total cache: '.$e->getMessage()); }
}
function koshopMarkBuyerRead($c) { $v=koshopChatVariables($c);$v['koshop_buyer_read_at']=time();$lastId=(int)koshopSafeProp($c,'last_msg_id',0);if($lastId>0)$v['koshop_buyer_read_message_id']=$lastId;koshopSaveChatVariables($c,$v); }
function koshopPersistSellerReply($c, $m, $kind = 'text', $throwOnFailure = false) {
    $messageId = (int)koshopSafeProp($m, 'id', 0);
    $replyTime = (int)koshopSafeProp($m, 'time', time());

    try {
        if ($messageId > 0) $c->last_msg_id = max((int)koshopSafeProp($c,'last_msg_id',0),$messageId);
        $c->last_op_msg_time = max((int)koshopSafeProp($c,'last_op_msg_time',0),$replyTime);
        $c->time = max((int)koshopSafeProp($c,'time',0),$replyTime);
        $c->user_status = 1;
        $c->updateThis(array('update'=>array('last_msg_id','last_op_msg_time','time','user_status')));
    } catch (Throwable $e) {
        error_log('[koshopchat] Failed to persist seller ' . $kind . ' reply chat state');
        if ($throwOnFailure) throw $e;
    }

    try {
        koshopMarkSellerRead($c,$messageId);
    } catch (Throwable $e) {
        error_log('[koshopchat] Failed to advance seller read cursor after ' . $kind . ' reply');
        if ($throwOnFailure) throw $e;
    }
    if ($throwOnFailure) koshopConfirmSellerChatState($c,array('last_msg_id','last_op_msg_time','time','user_status','chat_variables'));
}

class KoshopIdempotencyException extends RuntimeException {
    public int $httpStatus;
    public function __construct(int $httpStatus, string $message) {
        parent::__construct($message);
        $this->httpStatus = $httpStatus;
    }
}

function koshopRequireIdempotencyKey($value) {
    if (!is_string($value)||!preg_match('/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/D', $value)) {
        throw new KoshopIdempotencyException(400, '发送请求缺少有效的幂等请求 ID，请刷新卖家工作台后重试。');
    }
    return $value;
}



/** Accept only canonical positive database message IDs without coercion. */
function koshopSellerLedgerMessageId($value) {
    if (is_int($value)) return $value > 0 ? (string)$value : null;
    if (!is_string($value) || !preg_match('/^[1-9][0-9]*$/D',$value)) return null;
    $max=(string)PHP_INT_MAX;
    return strlen($value)>strlen($max)||(strlen($value)===strlen($max)&&strcmp($value,$max)>0) ? null : $value;
}
function koshopSellerLedgerResponseId($response) {
    if (!is_array($response) || ($response['ok']??null)!==true || !is_array($response['message']??null)) return null;
    return koshopSellerLedgerMessageId($response['message']['id']??null);
}
function koshopSellerLedgerStoredResponse($record) {
    $response=json_decode($record['response_json'],true,512,JSON_BIGINT_AS_STRING);
    $expected=koshopSellerLedgerMessageId($record['message_id']??null);
    if ($expected===null || koshopSellerLedgerResponseId($response)!==$expected) return null;
    return $response;
}
// Ledger identifiers are not sufficient proof of ownership when the record
// is damaged. Verify the canonical persisted seller message's conversation.
function koshopSellerLedgerOwnsMessage($row,$chatId) {
    return is_array($row) && koshopSellerLedgerMessageId($row['message_chat_id']??null)===(string)(int)$chatId
        && koshopSellerLedgerMessageId($row['message_user_id']??null)!==null;
}
function koshopSellerLedgerLookupMessage(PDO $db,$messageId,$chatId) {
    $stmt=$db->prepare('SELECT chat_id AS message_chat_id,user_id AS message_user_id FROM lh_msg WHERE id=? LIMIT 1');
    $stmt->execute(array((int)$messageId));
    return koshopSellerLedgerOwnsMessage($stmt->fetch(PDO::FETCH_ASSOC),$chatId);
}
function koshopSellerFreshReadAuthority($chat,$operatorId){
    if(!is_object($chat))return false;
    try{return koshopOperatorCanReadChat($chat,$operatorId,true,true);}
    catch(KoshopOperatorAuthorityUnavailable $e){throw new KoshopIdempotencyException(503,'客服会话授权暂不可用，请稍后重试。');}
}
// Unread counts may contain global information if the authenticated
// operator previously had all-department/remote/closed permission. Check
// current authority both before obtaining a count and before returning it.
function koshopUnreadOperatorContext($operatorId){
    try{$context=koshopLoadOperatorContext($operatorId,true,true);}
    catch(KoshopOperatorAuthorityUnavailable $e){throw new KoshopIdempotencyException(503,'未读会话授权暂不可用，请稍后重试。');}
    if($context===null)throw new KoshopIdempotencyException(403,'客服操作员不存在或已停用');
    return $context;
}
function koshopUnreadCountIfCurrent($operatorId,$initialContext,$count,$fallbackDeadlineNs=null):int{
    $current=koshopUnreadOperatorContext($operatorId);
    if(!koshopOperatorReadScopeMatches($initialContext,$current))
        throw new KoshopIdempotencyException(403,'未读会话授权已变更，请重新查询。');
    if($fallbackDeadlineNs!==null&&hrtime(true)>=$fallbackDeadlineNs)
        throw new KoshopIdempotencyException(503,'未读会话统计暂不可用，请稍后重试。');
    return (int)$count;
}
// Cooperative budget for only the legacy PHP fallback, including elapsed
// time on the preceding fast paths. It cannot interrupt an active SQL
// statement, but must not launch another query or publish a partial count.
function koshopRequireUnreadFallbackBudget($deadlineNs,$operatorId,$initialContext):void{
    if(hrtime(true)<$deadlineNs)return;
    // A known authority change still takes precedence over temporary
    // performance unavailability, even if we stopped scanning early.
    koshopUnreadCountIfCurrent($operatorId,$initialContext,0);
    throw new KoshopIdempotencyException(503,'未读会话统计暂不可用，请稍后重试。');
}
// Read authorization must use the current native row and distinguish a
// storage outage from confirmed absence/revocation. Do not reuse the cached
// ORM chat for a later authorization checkpoint.
function koshopSellerRequireCurrentReadChat($id,$operatorId){
    try{$chat=erLhcoreClassModelChat::fetch($id,false,true);}
    catch(ezcPersistentObjectNotFoundException $e){$chat=false;}
    catch(Throwable $e){throw new KoshopIdempotencyException(503,'客服会话授权暂不可用，请稍后重试。');}
    if(!$chat||!koshopSellerFreshReadAuthority($chat,$operatorId))
        throw new KoshopIdempotencyException(404,'会话不存在');
    return $chat;
}
function koshopGetSellerReplyStatus($chatId, $kind, $requestId, $operatorId = null) {
    if (!is_string($kind)||!in_array($kind, array('text', 'media', 'card'), true)) {
        throw new KoshopIdempotencyException(400, '发送类型无效。');
    }
    $requestId = koshopRequireIdempotencyKey($requestId);
    $db = ezcDbInstance::get();
    try {
        if ($operatorId !== null) {
            // Take the current permission tuple and ledger status from the
            // same SQL snapshot. A transferred chat must not reveal a
            // committed response or request existence to the prior operator.
            $stmt = $db->prepare(
                'SELECT c.user_id,c.dep_id,c.status,i.request_id AS match_request_id,i.message_id,i.response_json,m.chat_id AS message_chat_id,m.user_id AS message_user_id ' .
                'FROM lh_chat c LEFT JOIN lh_koshop_message_idempotency i ' .
                'ON i.chat_id=c.id AND i.action=? AND i.request_id=? LEFT JOIN lh_msg m ON m.id=i.message_id WHERE c.id=? LIMIT 1'
            );
            if ($stmt === false || $stmt->execute(array((string)$kind,(string)$requestId,(int)$chatId)) !== true)
                throw new KoshopIdempotencyException(503,'发送结果查询暂不可用，请稍后重试。');
            $record = $stmt->fetch(PDO::FETCH_ASSOC);
            if ($record === false && $stmt->errorCode() !== null && $stmt->errorCode() !== '00000')
                throw new KoshopIdempotencyException(503,'发送结果查询暂不可用，请稍后重试。');
            if (!is_array($record) || !koshopSellerFreshReadAuthority((object)$record,$operatorId)) {
                throw new KoshopIdempotencyException(404,'会话不存在');
            }
            if ($record['match_request_id']===null) return array('status'=>'not_found');
        } else {
            // Internal ledger fixtures only; the HTTP route always supplies
            // the mapped operator ID.
            $stmt = $db->prepare(
                'SELECT i.request_id AS match_request_id,i.message_id,i.response_json,m.chat_id AS message_chat_id,m.user_id AS message_user_id FROM lh_koshop_message_idempotency i ' .
                'LEFT JOIN lh_msg m ON m.id=i.message_id WHERE i.chat_id = ? AND i.action = ? AND i.request_id = ? LIMIT 1'
            );
            if ($stmt === false || $stmt->execute(array((int)$chatId, (string)$kind, (string)$requestId)) !== true)
                throw new KoshopIdempotencyException(503,'发送结果查询暂不可用，请稍后重试。');
            $record = $stmt->fetch(PDO::FETCH_ASSOC);
            if ($record === false && $stmt->errorCode() !== null && $stmt->errorCode() !== '00000')
                throw new KoshopIdempotencyException(503,'发送结果查询暂不可用，请稍后重试。');
        }
    } catch (Throwable $e) {
        $errorInfo = $e instanceof PDOException ? ($e->errorInfo ?? array()) : array();
        $missingTable = (string)($errorInfo[0] ?? '') === '42S02'
            || (int)($errorInfo[1] ?? 0) === 1146
            || stripos($e->getMessage(), 'no such table') !== false;
        if ($missingTable) {
            throw new KoshopIdempotencyException(503, '发送结果查询暂不可用，请先完成客服数据库升级。');
        }
        throw $e;
    }
    if (!is_array($record)) return array('status' => 'not_found');
    // Legacy case-insensitive collation can match another attempt. Authorize
    // first, then reject the non-identical token instead of acknowledging it.
    if (!is_string($record['match_request_id']??null)||!hash_equals($record['match_request_id'],$requestId))
        throw new KoshopIdempotencyException(409,'请求 ID 与已保存的发送记录不完全匹配');
    // A compacted receipt is an immutable no-resend fence, never a new
    // attempt and never a fabricated committed message.
    if (($record['response_json']??null)==='{"koshopLedgerArchived":1}') {
        $result=array('status'=>'archived');
        if(koshopSellerLedgerOwnsMessage($record,$chatId)) {
            $id=koshopSellerLedgerMessageId($record['message_id']??null);
            if($id!==null)$result['messageId']=$id;
        }
        return $result;
    }
    if (!is_string($record['response_json']) || $record['response_json'] === '') {
        return array('status' => 'processing');
    }
    $response = koshopSellerLedgerStoredResponse($record);
    if ($response === null || !koshopSellerLedgerOwnsMessage($record,$chatId)) {
        throw new RuntimeException('Stored seller message idempotency response is invalid');
    }
    return array('status' => 'committed', 'message' => $response['message']);
}

function koshopCanonicalPayload($value) {
    if (!is_array($value)) return $value;
    if (array_is_list($value)) return array_map('koshopCanonicalPayload', $value);
    ksort($value, SORT_STRING);
    foreach ($value as $key => $item) $value[$key] = koshopCanonicalPayload($item);
    return $value;
}

function koshopSellerReplyPayloadHash($kind, $payload) {
    $canonical = koshopCanonicalPayload(array('kind' => (string)$kind, 'payload' => $payload));
    return hash('sha256', json_encode($canonical, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));
}

/**
 * Re-read and lock the current conversation in the same transaction as the
 * idempotency result. A transfer or close after the initial HTTP access check
 * must not permit a new send or reveal a cached reply to a stale operator.
 */
/** An order card's verified buyer scope must still hold under the chat row lock. */
function koshopSellerOrderProofForCard($card) {
    if (($card['koshopType']??'') !== 'order_card') return null;
    $proof=$card['koshopOrderAuthorization']??null;
    if (!is_array($proof)) throw new KoshopIdempotencyException(403,'订单会话身份未核验');
    $kind=$proof['kind']??'';
    if ($kind==='registered' && is_string($proof['userId']??null)
        && preg_match('/^[1-9][0-9]*$/D',$proof['userId'])===1
        && strlen($proof['userId'])<=20
        && (strlen($proof['userId'])<20||strcmp($proof['userId'],'18446744073709551615')<=0))
        return ['kind'=>'registered','userId'=>$proof['userId']];
    if ($kind==='guest' && is_string($proof['proof']??null) && $proof['proof']!==''
        && (in_array($proof['proof'],array($card['orderId']??null,$card['orderNo']??null),true))) {
        return ['kind'=>'guest','proof'=>$proof['proof']];
    }
    throw new KoshopIdempotencyException(403,'订单会话身份未核验');
}
function koshopSellerOrderScopeMatches($row,$proof) {
    if ($proof===null) return true;
    $v=koshopChatVariables((object)$row);
    $uid=$v['koshop_user_id']??null;
    if ($proof['kind']==='registered') {
        return (is_string($uid)||is_int($uid)) && (string)$uid===$proof['userId']
            && in_array($v['koshop_identity_verified']??null,array(1,'1'),true);
    }
    if ($proof['kind']!=='guest' || !($uid===null||$uid==='')) return false;
    $guestIds=$v['koshop_guest_order_ids']??null;
    if (!is_array($guestIds)||!array_is_list($guestIds)) return false;
    foreach ($guestIds as $id) {
        if ((is_string($id)||is_int($id)) && (string)$id===$proof['proof']) return true;
    }
    return false;
}
function koshopSellerReplyAuthorizer($chat, $operatorId, $orderProof = null) {
    return function (PDO $db) use ($chat, $operatorId, $orderProof) {
        if (!$db->inTransaction()) throw new RuntimeException('Seller reply authorization requires a transaction');
        $lock = $db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql' ? ' FOR UPDATE' : '';
        $stmt = $db->prepare('SELECT * FROM lh_chat WHERE id = ? LIMIT 1' . $lock);
        if ($stmt === false || $stmt->execute(array((int)$chat->id)) !== true)
            throw new KoshopIdempotencyException(503,'客服会话授权暂不可用，请稍后重试。');
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if ($row === false && $stmt->errorCode() !== null && $stmt->errorCode() !== '00000')
            throw new KoshopIdempotencyException(503,'客服会话授权暂不可用，请稍后重试。');
        if (!is_array($row) || !koshopSellerFreshReadAuthority((object)$row,$operatorId)) {
            throw new KoshopIdempotencyException(404, '会话不存在');
        }
        if (!koshopOperatorCanWriteChat((object)$row, $operatorId)) {
            throw new KoshopIdempotencyException(403, '当前客服对该会话只有只读权限');
        }
        if (!koshopSellerOrderScopeMatches($row,$orderProof)) {
            throw new KoshopIdempotencyException(403,'订单归属或当前会话买家身份已变更');
        }
        // The native LHC model supports setState(); refresh its entire row
        // under the lock before auto-accept and reply state persistence.
        $chat->setState($row);
    };
}


/** A retried card identifies the exact selected item, not its mutable display fields. */
function koshopSellerCardIntent($payload) {
    if (!is_array($payload)) return null;
    $type=$payload['koshopType']??null;
    if ($type!=='product_card'&&$type!=='order_card') return null;
    $value=$payload[$type==='product_card'?'productId':'orderId']??null;
    if (!is_string($value)&&!is_int($value)) return null;
    $id=(string)$value;
    if(preg_match('/^[1-9][0-9]*$/D',$id)!==1||strlen($id)>20||
        (strlen($id)===20&&strcmp($id,'18446744073709551615')>0))return null;
    return array('type'=>$type,'id'=>$id);
}

function koshopSellerCommittedCardMatches($response,$intent) {
    $message=$response['message']??null;
    return is_array($intent)&&is_array($message)&&($message['sender']??null)==='seller'&&
        ($message['type']??null)===($intent['type']??null)&&
        koshopSellerCardIntent($message['card']??null)===$intent;
}

function koshopExecuteIdempotentSellerReply($chatId, $kind, $requestId, $payloadHash, callable $createResponse, ?callable $authorize = null, $cardIntent = null) {
    $requestId=koshopRequireIdempotencyKey($requestId);
    $db = ezcDbInstance::get();
    $driver = $db->getAttribute(PDO::ATTR_DRIVER_NAME);

    if ($db->inTransaction()) {
        throw new KoshopIdempotencyException(503, '客服发送事务状态异常，请稍后重试。');
    }

    // Age is not evidence that a committed or uncertain request can safely
    // be forgotten: client and server clocks can be skewed independently.
    // Never delete an identity as a side effect of another send. A separate
    // approved retention/compaction plan must retain the unique identity fence.

    try {
        if ($db->beginTransaction() !== true || !$db->inTransaction()) {
            throw new KoshopIdempotencyException(503, '客服发送事务未启动，请稍后重试。');
        }
        $insertSql = $driver === 'sqlite'
            ? 'INSERT OR IGNORE INTO lh_koshop_message_idempotency (chat_id, action, request_id, payload_hash, message_id, response_json, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?)'
            : 'INSERT IGNORE INTO lh_koshop_message_idempotency (chat_id, action, request_id, payload_hash, message_id, response_json, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?)';
        $insert = $db->prepare($insertSql);
        $now = time();
        $insert->execute(array((int)$chatId, (string)$kind, (string)$requestId, (string)$payloadHash, $now, $now));
        $inserted = $insert->rowCount() === 1;

        $lock = $driver === 'mysql' ? ' FOR UPDATE' : '';
        $select = $db->prepare('SELECT request_id, payload_hash, message_id, response_json FROM lh_koshop_message_idempotency WHERE chat_id = ? AND action = ? AND request_id = ?' . $lock);
        $select->execute(array((int)$chatId, (string)$kind, (string)$requestId));
        $existing = $select->fetch(PDO::FETCH_ASSOC);
        if (!is_array($existing)) {
            throw new RuntimeException('Could not read seller message idempotency record');
        }

        // Revalidate even replays; no cached response or new message can be
        // returned using the stale conversation state from request entry.
        if ($authorize !== null) $authorize($db);
        if (!is_string($existing['request_id']??null)||!hash_equals($existing['request_id'],$requestId))
            throw new KoshopIdempotencyException(409,'请求 ID 与已保存的发送记录不完全匹配');

        $samePayload=hash_equals((string)$existing['payload_hash'], (string)$payloadHash);
        $matchCardIntent=$kind==='card'&&is_array($cardIntent);
        if (!$samePayload&&!$matchCardIntent) throw new KoshopIdempotencyException(409, '该发送请求 ID 已用于不同内容，请重新发送当前内容。');

        if (!$inserted) {
            if (($existing['response_json']??null)==='{"koshopLedgerArchived":1}')
                throw new KoshopIdempotencyException(409,'旧发送回执已归档，请核实历史消息；本次未重发。');
            if (!is_string($existing['response_json']) || $existing['response_json'] === '') {
                throw new KoshopIdempotencyException(409, '相同发送请求仍在处理中，请刷新会话后确认发送结果。');
            }
            $cached = koshopSellerLedgerStoredResponse($existing);
            if ($cached === null || !koshopSellerLedgerLookupMessage($db,$existing['message_id'],$chatId)) {
                throw new RuntimeException('Stored seller message idempotency response is invalid');
            }
            if ($matchCardIntent&&!koshopSellerCommittedCardMatches($cached,$cardIntent)) throw new KoshopIdempotencyException(409,'该发送请求 ID 已用于不同内容，请重新发送当前内容。');
            if ($db->commit() !== true) {
                throw new KoshopIdempotencyException(503, '客服发送提交结果未确认，请刷新会话后确认发送结果。');
            }
            $cached['idempotentReplay'] = true;
            return $cached;
        }

        $response = $createResponse();
        if ($matchCardIntent&&!koshopSellerCommittedCardMatches($response,$cardIntent)) throw new RuntimeException('Created seller card does not match the selected item');
        $messageId = koshopSellerLedgerResponseId($response);
        if ($messageId === null || !koshopSellerLedgerLookupMessage($db,$messageId,$chatId)) {
            throw new RuntimeException('Seller message creation did not return a persisted message');
        }

        $responseJson = json_encode($response, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        $update = $db->prepare('UPDATE lh_koshop_message_idempotency SET message_id = ?, response_json = ?, updated_at = ? WHERE chat_id = ? AND action = ? AND request_id = ?');
        $update->execute(array((int)$messageId, $responseJson, time(), (int)$chatId, (string)$kind, (string)$requestId));
        if ($update->rowCount() !== 1) {
            throw new RuntimeException('Could not persist seller message idempotency response');
        }

        if ($db->commit() !== true) {
            throw new KoshopIdempotencyException(503, '客服发送提交结果未确认，请刷新会话后确认发送结果。');
        }
        return $response;
    } catch (Throwable $e) {
        try {
            if ($db->inTransaction() && $db->rollBack() !== true)
                error_log('[koshopchat] Seller message rollback could not be confirmed');
        } catch (Throwable $rollbackError) {
            error_log('[koshopchat] Seller message rollback failed; original send error retained');
        }
        if ($e instanceof KoshopIdempotencyException) throw $e;

        $errorInfo = $e instanceof PDOException ? ($e->errorInfo ?? array()) : array();
        $missingTable = (string)($errorInfo[0] ?? '') === '42S02'
            || (int)($errorInfo[1] ?? 0) === 1146
            || stripos($e->getMessage(), 'no such table') !== false;
        if ($missingTable) {
            error_log('[koshopchat] Seller message idempotency table is missing; run the LHC database update to DB_VERSION 356.');
            throw new KoshopIdempotencyException(503, '客服发送保护尚未初始化，请先完成 Live Helper Chat 数据库升级。');
        }
        throw $e;
    }
}

function koshopUnreadCounts($chats) {
    $markers = array();
    foreach ((array)$chats as $chat) {
        $v = koshopChatVariables($chat);
        $markers[] = array(
            'chat_id' => (int)$chat->id,
            'has_read_message_id' => array_key_exists('koshop_seller_read_message_id', $v),
            'read_message_id' => (int)($v['koshop_seller_read_message_id'] ?? 0),
            'has_read_at' => array_key_exists('koshop_seller_read_at', $v),
            'read_at' => (int)($v['koshop_seller_read_at'] ?? 0),
            'user_status' => (int)koshopSafeProp($chat, 'user_status', 1),
        );
    }
    $plan = koshopBuildUnreadQueryPlan($markers);
    if ($plan['where'] === '') return array();

    $db = ezcDbInstance::get();
    $legacySql = 'SELECT chat_id, COUNT(*) AS unread_count FROM lh_msg WHERE (' . $plan['where'] . ') GROUP BY chat_id';
    // An unread poll can query many batches before the index migration runs.
    // Remember error 1176 for this PDO connection only, within this request.
    static $missingCompositeIndexFor = null;
    if ($db !== $missingCompositeIndexFor && $db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql') {
        // MariaDB's automatic range choice is materially slower for this large
        // OR predicate even when EXPLAIN names the composite key. Force the
        // measured plan, but preserve compatibility before DB_VERSION 354 runs.
        $optimizedSql = 'SELECT chat_id, COUNT(*) AS unread_count FROM lh_msg FORCE INDEX (chat_user_id_id) WHERE (' . $plan['where'] . ') GROUP BY chat_id';
        try {
            $stmt = $db->prepare($optimizedSql);
            if ($stmt === false || $stmt->execute($plan['params']) !== true)
                throw new RuntimeException('Unread count query failed');
        } catch (PDOException $e) {
            if ((int)($e->errorInfo[1] ?? 0) !== 1176) throw $e;
            $missingCompositeIndexFor = $db;
            error_log('[koshopchat] Unread composite index chat_user_id_id is missing; using legacy query until LHC schema update completes.');
            $stmt = $db->prepare($legacySql);
            if ($stmt === false || $stmt->execute($plan['params']) !== true)
                throw new RuntimeException('Unread count query failed');
        }
    } else {
        // Older schemas and SQLite both use the same predicate without an index hint.
        $stmt = $db->prepare($legacySql);
        if ($stmt === false || $stmt->execute($plan['params']) !== true)
                throw new RuntimeException('Unread count query failed');
    }
    $counts = array();
    $rows=$stmt->fetchAll(PDO::FETCH_ASSOC);
    if (!is_array($rows)||($stmt->errorCode()!==null&&$stmt->errorCode()!=='00000'))
        throw new RuntimeException('Unread count fetch failed');
    foreach ($rows as $row) {
        $counts[(int)$row['chat_id']] = koshopUnreadCountValue($row['unread_count']??null);
    }
    return $counts;
}
function koshopLegacyLastMessages($chatIds) {
    $messages = array();
    $ids = array_values(array_unique(array_filter(array_map('intval', (array)$chatIds), function ($id) { return $id > 0; })));
    foreach (array_chunk($ids, 100) as $batch) {
        // One request per batch, keeping an indexed latest-by-ID lookup for each
        // chat instead of grouping or scanning its entire message history.
        $wanted = 'SELECT ? AS chat_id' . str_repeat(' UNION ALL SELECT ?', count($batch) - 1);
        try {
            $stmt = ezcDbInstance::get()->prepare(
                "SELECT m.chat_id, m.msg, m.time, m.meta_msg FROM ($wanted) AS wanted
                 INNER JOIN lh_msg AS m ON m.id = (
                    SELECT newest.id FROM lh_msg AS newest
                    WHERE newest.chat_id = wanted.chat_id
                    ORDER BY newest.id DESC LIMIT 1
                 )"
            );
            if ($stmt === false || !$stmt->execute($batch)) {
                throw new RuntimeException('Could not load latest messages as a batch');
            }
            foreach ($stmt->fetchAll(PDO::FETCH_OBJ) as $message) {
                $messages[(int)$message->chat_id] = $message;
            }
        } catch (Throwable $e) {
            // Keep the fallback batched as well. A database regression must not
            // turn one conversation-list request into one query per legacy chat.
            error_log('[koshopchat] Batched legacy last-message lookup failed; using grouped fallback: ' . $e->getMessage());
            try {
                $placeholders = implode(',', array_fill(0, count($batch), '?'));
                $fallback = ezcDbInstance::get()->prepare(
                    "SELECT m.chat_id, m.msg, m.time, m.meta_msg FROM lh_msg AS m
                     INNER JOIN (
                        SELECT chat_id, MAX(id) AS latest_id
                        FROM lh_msg
                        WHERE chat_id IN ($placeholders)
                        GROUP BY chat_id
                     ) AS latest ON latest.latest_id = m.id"
                );
                if ($fallback === false || !$fallback->execute($batch)) {
                    throw new RuntimeException('Could not load grouped legacy latest messages');
                }
                foreach ($fallback->fetchAll(PDO::FETCH_OBJ) as $message) {
                    $messages[(int)$message->chat_id] = $message;
                }
            } catch (Throwable $fallbackError) {
                error_log('[koshopchat] Grouped legacy last-message fallback failed; leaving messages unavailable: ' . $fallbackError->getMessage());
                foreach ($batch as $id) $messages[$id] = null;
            }
        }
    }
    return $messages;
}
function koshopChatItems($chats) {
    $lastIds = array();
    foreach ((array)$chats as $chat) {
        $lastId = (int)koshopSafeProp($chat, 'last_msg_id', 0);
        if ($lastId > 0) $lastIds[] = $lastId;
    }
    $lastMessages = array();
    if ($lastIds) {
        foreach (erLhcoreClassModelmsg::getList(array('filterin' => array('id' => array_values(array_unique($lastIds))), 'sort' => false, 'limit' => false)) as $message) {
            $lastMessages[(int)$message->id] = $message;
        }
    }

    // Legacy chats with no valid cached last message are resolved in bounded
    // batches using the chat_id/id index, never one ORM query per conversation.
    $legacyChatIds = array();
    foreach ((array)$chats as $chat) {
        $lastId = (int)koshopSafeProp($chat, 'last_msg_id', 0);
        if (!isset($lastMessages[$lastId])) $legacyChatIds[] = (int)$chat->id;
    }
    $unreadCounts = koshopUnreadCounts($chats);
    $legacyLast = koshopLegacyLastMessages($legacyChatIds);
    $items = array();
    foreach ((array)$chats as $chat) {
        $lastId = (int)koshopSafeProp($chat, 'last_msg_id', 0);
        $id = (int)$chat->id;
        $last = $lastMessages[$lastId] ?? ($legacyLast[$id] ?? null);
        $items[] = chatItem($chat, $last, (int)($unreadCounts[$id] ?? 0));
    }
    return $items;
}
function koshopAttachment($raw,$meta=''){$kind=is_string($meta)&&$meta!==''?json_decode($meta,true):null;if(is_array($kind)&&($kind['koshopMessageKind']??null)==='text')return null;$x=json_decode((string)$raw,true);return is_array($x)&&isset($x['koshopType'])?koshopChatSanitizeAttachment($x):null;}
function koshopMessagePreview($m){if(!$m)return '暂无消息';$a=koshopAttachment($m->msg,$m->meta_msg??'');if(!$a)return (string)$m->msg;$t=$a['koshopType']??'';if($t==='image')return '[图片]';if($t==='video')return '[视频]';if($t==='file')return '[文件]'.(!empty($a['fileName'])?' '.$a['fileName']:'');return (string)($a['text']??'附件');}
function koshopMessageReadState($m,$c){$v=koshopChatVariables($c);$buyer=koshopMessageSender($m)==='buyer';$cursorKey=$buyer?'koshop_seller_read_message_id':'koshop_buyer_read_message_id';if(array_key_exists($cursorKey,$v))return (int)$m->id<=(int)$v[$cursorKey];$at=$buyer?(int)($v['koshop_seller_read_at']??0):(int)($v['koshop_buyer_read_at']??0);return (int)$m->time<=$at;}
function koshopMessageItem($m,$c,$sellerAvatar='') { $sellerAvatar=koshopChatSafeContentURL($sellerAvatar);$a=koshopAttachment($m->msg,$m->meta_msg??'');$sender=koshopMessageSender($m);$read=koshopMessageReadState($m,$c);$sellerName=trim((string)koshopSafeProp($m,'name_support',''))?:'店铺客服';return array('id'=>(int)$m->id,'sender'=>$sender,'type'=>$a?$a['koshopType']:'text','content'=>$a?($a['text']??'附件'):(string)$m->msg,'url'=>$a?($a['url']??''):'','thumbnailUrl'=>$a?($a['thumbnailUrl']??($a['url']??'')):'','fileName'=>$a?($a['fileName']??''):'','mimeType'=>$a?($a['mimeType']??''):'','size'=>$a?(int)($a['size']??0):0,'createdAt'=>koshopBeijingDate((int)$m->time),'createdAtText'=>koshopBeijingDate((int)$m->time,'Y-m-d H:i:s'),'read'=>$read,'readText'=>$read?'已读':'未读','senderName'=>$sender==='seller'?$sellerName:koshopBuyerName($c),'senderAvatar'=>$sender==='seller'?$sellerAvatar:koshopBuyerAvatar($c),'buyerName'=>koshopBuyerName($c),'buyerAvatar'=>koshopBuyerAvatar($c),'sellerName'=>$sellerName,'sellerAvatar'=>$sellerAvatar,'card'=>$a); }
function chatItem($c,$last=null,$unreadCount=0) { $avatar=koshopBuyerAvatar($c);$status=(int)koshopSafeProp($c,'status',0);$t=$last?(int)$last->time:(int)$c->time;$v=koshopChatVariables($c);$orderCount=(int)($v['koshop_order_count']??0);$product=$v['koshop_product']??array();return array('id'=>(int)$c->id,'buyerName'=>koshopBuyerName($c),'buyerAvatar'=>$avatar,'avatar'=>$avatar,'buyerEmail'=>(string)koshopSafeProp($c,'email',''),'buyerPhone'=>(string)koshopSafeProp($c,'phone',''),'lastMessage'=>koshopMessagePreview($last),'lastMessageAt'=>$t?koshopBeijingDate($t,'H:i'):'','lastMessageTime'=>$t,'lastMessageId'=>$last?(int)$last->id:(int)koshopSafeProp($c,'last_msg_id',0),'unread'=>$unreadCount>0,'unreadCount'=>$unreadCount,'status'=>$status===2?'closed':($status===0?'pending':'active'),'isOnline'=>(int)$c->user_status_front===0,'isStarred'=>!empty($v['koshop_starred']),'isPinned'=>!empty($v['koshop_pinned']),'hasOrders'=>$orderCount>0,'orderCount'=>$orderCount,'hasProduct'=>!empty($product)||!empty($v['koshop_product_id'])||!empty($v['koshop_last_product_id']),'source'=>(string)($v['koshop_source']??'storefront'));}

try {
    if ($action === 'unread') {
        $unreadStartedNs = hrtime(true);
        $operator = koshopUnreadOperatorContext($operatorId);
        // The global aggregate is safe only for an operator whose LHC role
        // explicitly grants every department, remote chats and closed chats.
        if ($operator['all_departments'] !== 0 && $operator['allow_open_remote'] && $operator['allow_open_closed']) {
            $cachedCount = koshopGetCachedUnreadTotal(ezcDbInstance::get());
            if ($cachedCount !== null) out(array('ok' => true, 'count' => koshopUnreadCountIfCurrent($operatorId,$operator,$cachedCount)));
        }
        // Restricted operators and uncached all-scope callers use one set
        // query grouped by the canonical permission tuple, never the global
        // shared cache for a restricted role.
        $scopedCount = koshopComputeOperatorUnreadAggregate(ezcDbInstance::get(), $operator, $operatorId);
        if ($scopedCount !== null) out(array('ok' => true, 'count' => koshopUnreadCountIfCurrent($operatorId,$operator,$scopedCount)));
        $count = 0;
        $beforeId = null;
        // Five seconds is the unread poll cadence. When both optimized
        // paths are unavailable, avoid stacks of obsolete full PHP scans.
        $fallbackDeadlineNs = $unreadStartedNs + 5_000_000_000;
        do {
            koshopRequireUnreadFallbackBudget($fallbackDeadlineNs,$operatorId,$operator);
            // Apply the LHC operator's owner/department/remote/closed scope in
            // SQL first, then re-check each returned row through the canonical
            // permission policy before counting unread messages.
            $page=koshopGetOperatorChatBatchPage($operatorId,$beforeId,500);
            koshopRequireUnreadFallbackBudget($fallbackDeadlineNs,$operatorId,$operator);
            if($page['rawCount']===0)break;
            if($page['chats'])$count+=array_sum(koshopUnreadCounts($page['chats']));
            koshopRequireUnreadFallbackBudget($fallbackDeadlineNs,$operatorId,$operator);
            $beforeId=$page['nextBeforeId'];
        } while ($page['hasMore']);
        out(array('ok' => true, 'count' => koshopUnreadCountIfCurrent($operatorId,$operator,$count,$fallbackDeadlineNs)));
    }

    if ($action === 'conversations') {
        // GET query values must not be coerced into a different cursor/page.
        // This also bounds the multiplication used in the live inbox offset.
        foreach (array('history','poll') as $flag) {
            if (array_key_exists($flag,$_GET)&&!in_array($_GET[$flag],array('','0','1',0,1),true))
                out(array('ok'=>false,'message'=>$flag.' 无效'),400);
        }
        foreach (array('tab','filter','keyword') as $field) {
            if (array_key_exists($field,$_GET)&&!is_string($_GET[$field]))
                out(array('ok'=>false,'message'=>$field.' 无效'),400);
        }
        $history=(string)($_GET['history']??'')==='1';
        $pollOnly=(string)($_GET['poll']??'')==='1';
        $size=array_key_exists('pageSize',$_GET)?koshopMessagePageInteger($_GET['pageSize'],true):($history?50:30);
        if ($size===null) out(array('ok'=>false,'message'=>'pageSize 无效'),400);
        // Explicit live expansion may return the bounded 500-row window.
        // History pages and background polling retain the 100-item ceiling.
        $size=min(($history||$pollOnly)?100:500,max(1,$size));
        if ($history) {
            $tab = (string)($_GET['tab'] ?? 'reception');
            $filter = strtolower(trim((string)($_GET['filter'] ?? 'all')));
            $keyword = trim((string)($_GET['keyword'] ?? ''));
            if (strlen($keyword) > 400) $keyword = function_exists('mb_substr') ? mb_substr($keyword, 0, 200, 'UTF-8') : substr($keyword, 0, 400);
            $beforeId = !array_key_exists('before_id',$_GET)||$_GET['before_id']===''?0:koshopMessagePageInteger($_GET['before_id'],true);
            if ($beforeId===null) out(array('ok' => false, 'message' => '历史会话游标无效'), 400);
            try{$historyAuthority=koshopLoadOperatorContext($operatorId,true,true);}
            catch(KoshopOperatorAuthorityUnavailable $e){out(array('ok'=>false,'message'=>'历史会话授权暂不可用，请稍后重试。'),503);}
            if($historyAuthority===null)out(array('ok'=>false,'message'=>'客服操作员不存在或已停用'),403);

            $scanBudget = 500;
            $batchSize = 100;
            $scanned = 0;
            $cursor = $beforeId;
            $items = array();
            $hasMore = false;

            // History is opt-in and cursor-paginated. It never participates in
            // the 2.5s live inbox poll and never auto-accepts or marks chats read.
            while ($scanned < $scanBudget && count($items) <= $size) {
                $batchLimit = min($batchSize, $scanBudget - $scanned);
                try{$batchIds=koshopGetOperatorHistoryChatIds($historyAuthority,$operatorId,$filter==='closed',$cursor,$batchLimit);}
                catch(Throwable $e){out(array('ok'=>false,'message'=>'历史会话查询暂不可用，请稍后重试。'),503);}
                if (!$batchIds) {
                    $hasMore = false;
                    break;
                }
                $rawBatchCount=count($batchIds);
                $scanned+=$rawBatchCount;
                $cursor=min($batchIds);
                // Never hydrate unrelated or empty IDs. Recheck the native
                // row against the initial scope after hydration.
                $selected=array_fill_keys($batchIds,true);
                $params=array('filterin'=>array('id'=>$batchIds),'sort'=>'id DESC','limit'=>$rawBatchCount);
                if($filter==='closed')$params['filter']=array('status'=>2);
                try{
                    $nativeRows=erLhcoreClassModelChat::getList($params);
                    if(!is_array($nativeRows))throw new RuntimeException('Invalid history hydration response');
                    // A partial native response is not a short *SQL* page.
                    // Advancing the selected cursor would permanently skip
                    // still-visible IDs absent due to hydration failure.
                    // A concurrent deletion/status change is safe to retry
                    // from the same cursor; genuine policy filtering below
                    // still advances by the raw selected batch.
                    $hydrated=array();
                    foreach($nativeRows as $chat){
                        $nativeId=is_object($chat)?koshopOperatorNonNegativeId($chat->id??null):null;
                        if(!$nativeId||!isset($selected[$nativeId])||isset($hydrated[$nativeId]))
                            throw new RuntimeException('Invalid history hydration identity');
                        $hydrated[$nativeId]=$chat;
                    }
                    if(count($hydrated)!==$rawBatchCount)
                        throw new RuntimeException('Incomplete history hydration response');
                    $batch=array_values($hydrated);
                }catch(Throwable $e){out(array('ok'=>false,'message'=>'历史会话查询暂不可用，请稍后重试。'),503);}
                $batch = koshopFilterChatsForOperator($batch, $operatorId);
                usort($batch,static fn($a,$b)=>(int)$b->id<=>(int)$a->id);
                $batchItems = koshopChatItems($batch);
                $items = array_merge($items, koshopFilterConversationItems($batchItems, $tab, $filter, $keyword));

                // Access filtering can shrink a full raw batch, even to zero.
                // Only a short raw batch proves the archive has been exhausted.
                if ($rawBatchCount < $batchLimit) {
                    $hasMore = false;
                    break;
                }
                $hasMore = true;
            }

            $hasExtra = count($items) > $size;
            if ($hasExtra) {
                $items = array_slice($items, 0, $size);
                // Resume immediately after the last returned conversation so
                // matches remaining in the scanned batch are not skipped.
                $cursor = (int)end($items)['id'];
                $hasMore = true;
            }
            $truncated = $hasMore && $scanned >= $scanBudget;
            try{
                $currentAuthority=koshopLoadOperatorContext($operatorId,true,true);
                $sameScope=koshopOperatorReadScopeMatches($historyAuthority,$currentAuthority);
                $stillVisible=$sameScope&&koshopOperatorHistoryIdsStillVisible($currentAuthority,$operatorId,$filter==='closed',array_column($items,'id'));
            }catch(Throwable $e){out(array('ok'=>false,'message'=>'历史会话授权暂不可用，请稍后重试。'),503);}
            if(!$stillVisible)out(array('ok'=>false,'message'=>'历史会话授权已变更，请重新加载。'),403);
            out(array(
                'ok' => true,
                'items' => koshopBoundConversationPreviews($items),
                'pagination' => array(
                    'pageSize' => $size,
                    'hasMore' => $hasMore,
                    'nextBeforeId' => $cursor,
                    'scanned' => $scanned,
                    'truncated' => $truncated
                )
            ));
        }

        $page = array_key_exists('page',$_GET)?koshopMessagePageInteger($_GET['page'],true):1;
        // At most 500 candidates can ever be browsed here; deeper history
        // uses the explicit cursor endpoint instead of huge page offsets.
        if ($page===null||$page>500) out(array('ok'=>false,'message'=>'会话页码无效或超出可查询范围'),400);
        $page=max(1,$page);
        $tab = (string)($_GET['tab'] ?? 'reception');
        $filter = (string)($_GET['filter'] ?? 'online');
        $keyword = trim((string)($_GET['keyword'] ?? ''));
        if (strlen($keyword) > 400) $keyword = function_exists('mb_substr') ? mb_substr($keyword, 0, 200, 'UTF-8') : substr($keyword, 0, 400);

        $scope = array();
        if ($filter === 'closed') {
            $scope['filter'] = array('status' => 2);
        } else {
            $scope['filterlt'] = array('status' => 2);
        }
        $needsBroadScan = $keyword !== '' || $tab !== 'reception' || !in_array($filter, array('online', 'all'), true);
        $candidateLimit = $pollOnly
            ? 100
            : ($needsBroadScan
                ? min(500, max(500, $page * $size))
                : min(500, max(100, $page * $size)));
        try{$operatorContext=koshopLoadOperatorContext($operatorId,true,true);}
        catch(KoshopOperatorAuthorityUnavailable $e){out(array('ok'=>false,'message'=>'客服会话授权暂不可用，请稍后重试。'),503);}
        if ($operatorContext === null) out(array('ok'=>false,'message'=>'客服操作员不存在或已停用'),403);
        // Exact global totals and the global candidate window are safe only
        // when the operator can see the whole requested scope.
        $canSeeWholeScope = $operatorContext['all_departments'] !== 0
            && $operatorContext['allow_open_remote']
            && ($filter !== 'closed' || $operatorContext['allow_open_closed']);
        $params = $scope + array('sort' => 'last_msg_id DESC', 'limit' => $candidateLimit);
        if ($canSeeWholeScope) {
            $candidateChats = erLhcoreClassModelChat::getList($params);
            $rawCandidateCount = count($candidateChats);
        } else {
            $selectedIds = koshopGetOperatorLiveChatIds($operatorContext,$operatorId,$filter==='closed',$candidateLimit);
            $rawCandidateCount = count($selectedIds);
            // Never submit an empty filterin (native ORM could interpret it
            // as an unrestricted query). Recheck membership after hydration.
            $candidateChats = array();
            if ($selectedIds) {
                $params['filterin'] = array('id'=>$selectedIds);
                $params['limit'] = $rawCandidateCount;
                $selected = array_fill_keys($selectedIds,true);
                $candidateChats = array_values(array_filter(erLhcoreClassModelChat::getList($params),
                    static fn($chat)=>isset($selected[koshopOperatorNonNegativeId($chat->id??null)])));
            }
        }
        $candidateChats = koshopFilterChatsForOperator($candidateChats, $operatorId);
        $items = koshopChatItems($candidateChats);
        $items = koshopSortConversationItems($items);
        $items = koshopFilterConversationItems($items, $tab, $filter, $keyword);
        $availableTotal = count($items);
        $total = $canSeeWholeScope
            ? (int)erLhcoreClassModelChat::getCount($scope)
            : count($candidateChats);
        $items = array_slice($items, ($page - 1) * $size, $size);
        // The hydrated candidate set also contributed pagination metadata.
        // Check that whole bounded set in the current authority before
        // returning previews, totals, or the expansion window.
        try{
            $currentAuthority=koshopLoadOperatorContext($operatorId,true,true);
            $sameScope=koshopOperatorReadScopeMatches($operatorContext,$currentAuthority);
            $candidateIds=array_map(static fn($chat)=>$chat->id??null,$candidateChats);
            $stillVisible=$sameScope&&koshopOperatorLiveIdsStillVisible($currentAuthority,$operatorId,$candidateIds);
        }catch(Throwable $e){out(array('ok'=>false,'message'=>'客服会话授权暂不可用，请稍后重试。'),503);}
        if(!$stillVisible)out(array('ok'=>false,'message'=>'会话授权已变更，请重新查询。'),403);

        out(array(
            'ok' => true,
            'items' => koshopBoundConversationPreviews($items),
            'pagination' => array(
                'page' => $page,
                'pageSize' => $size,
                'total' => $total,
                'availableTotal' => $availableTotal,
                'truncated' => $rawCandidateCount >= $candidateLimit,
                'candidateLimit' => $candidateLimit
            )
        ));
    }

    $c = koshopSellerRequireCurrentReadChat($id,$operatorId);
    if (in_array($action, array('upload', 'cards', 'read', 'star', 'pin'), true)
        || ($action === 'messages' && ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST')) {
        if (!koshopOperatorCanWriteChat($c, $operatorId)) {
            out(array('ok' => false, 'message' => '当前客服对该会话只有只读权限'), 403);
        }
    }


    if ($action === 'send-status' && $_SERVER['REQUEST_METHOD'] === 'GET') {
        $kind = $_GET['kind'] ?? '';
        $requestId = $_GET['requestId'] ?? '';
        out(array_merge(array('ok' => true), koshopGetSellerReplyStatus($id, $kind, $requestId, $operatorId)));
    }

    if ($action === 'conversation') {
        out(array(
            'ok' => true,
            'conversation' => array(
                'id' => $id,
                'buyerName' => koshopBuyerName($c),
                'buyerAvatar' => koshopBuyerAvatar($c),
                'avatar' => koshopBuyerAvatar($c),
                'status' => (int)koshopSafeProp($c, 'status', 0) === 2 ? 'closed' : ((int)koshopSafeProp($c, 'status', 0) === 0 ? 'pending' : 'active'),
                
                'buyerId' => 'chat:' . (int)$id,
                'source' => 'Live Helper Chat', 'context' => koshopSellerConversationContext($c)
            )
        ));
    }

    if ($action === 'upload' && $_SERVER['REQUEST_METHOD'] === 'POST') {
        if((int)($_SERVER['CONTENT_LENGTH']??0)>54*1024*1024)out(array('ok'=>false,'message'=>'上传请求不能超过 54MB'),413);
        if(!isset($_FILES['file']))out(array('ok'=>false,'message'=>'请选择文件'),422);
        $requestId=koshopRequireIdempotencyKey($_POST['requestId']??'');
        $type=$_POST['type']??'file';
        if(!in_array($type,array('image','video'),true))out(array('ok'=>false,'message'=>'文件类型不支持'),422);
        $validated=koshopValidateMediaUploadPart($_FILES['file'],$type);
        if(!$validated['ok'])out(array('ok'=>false,'message'=>$validated['message']),$validated['status']);
        $f=$validated['file'];$mime=$validated['mime'];
        $fileHash = hash_file('sha256', $f['tmp_name']);
        if (!is_string($fileHash)) throw new Exception('无法校验上传文件');
        $fileName = basename((string)$f['name']);
        $sellerName = koshopOperatorDisplayName($operatorId);
        $thumbnailFile = null;
        $thumbnailExtension = '';
        if ($type === 'video' && isset($_FILES['thumbnail'])) {
            $thumb=koshopValidateMediaUploadPart($_FILES['thumbnail'],'thumbnail');
            if($thumb['ok']){
                $thumbnailFile=$thumb['file'];
                $thumbnailExtension='.'. $thumb['extension'];
            }
        }
        $payloadHash = koshopSellerReplyPayloadHash('media', array(
            'type' => $type, 'fileHash' => $fileHash,
            'fileName' => $fileName, 'size' => (int)$f['size']
        ));
        $db = ezcDbInstance::get();
        $dir = getenv('KOSHOP_UPLOAD_DIR') ?: dirname(__DIR__, 3) . '/var/koshop_uploads';
        $storedName = bin2hex(random_bytes(20)) . '.' . $validated['extension'];
        $thumbnailName = $thumbnailFile !== null ? bin2hex(random_bytes(20)) . $thumbnailExtension : null;
        // Commit a durable manifest before entering the message transaction. If
        // PHP is killed after moving a file, cron can still identify and reclaim it.
        try {
            if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) throw new KoshopMediaStorageException('Media upload storage directory is unavailable');
            $uploadId = koshopRegisterMediaUpload($db, $id, $requestId, $storedName, $thumbnailName, null, $dir);
        } catch (Throwable $e) {
            $failure = koshopMediaUploadFailure($e, true);
            throw new KoshopIdempotencyException($failure['status'], $failure['message']);
        }
        $uploadAttached = false;
        try {
            $response = koshopExecuteIdempotentSellerReply($id, 'media', $requestId, $payloadHash, function () use ($db, $c, $id, $f, $type, $mime, $fileName, $sellerName, $thumbnailFile, $storedName, $thumbnailName, $dir, &$uploadAttached, $uploadId, $operatorId) {
                $filePath = $dir . '/' . $storedName;
                if (!move_uploaded_file($f['tmp_name'], $filePath)) throw new KoshopMediaStorageException('Unable to persist uploaded primary media');
                $base = rtrim(getenv('KOSHOP_UPLOAD_BASE_URL') ?: 'https://kefu.cn12.vip/var/koshop_uploads', '/');
                $thumbUrl = $type === 'image' ? $base . '/' . $storedName : '';
                $movedThumbnailName = null;
                if ($thumbnailFile !== null && $thumbnailName !== null) {
                    $thumbnailPath = $dir . '/' . $thumbnailName;
                    if (move_uploaded_file($thumbnailFile['tmp_name'], $thumbnailPath)) {
                        $thumbUrl = $base . '/' . $thumbnailName;
                        $movedThumbnailName = $thumbnailName;
                    } else {
                        clearstatcache(true, $thumbnailPath);
                        if (is_link($thumbnailPath) || file_exists($thumbnailPath)) throw new KoshopMediaStorageException('Unable to persist uploaded thumbnail');
                    }
                }
                koshopSyncStoredMediaUpload($dir, $storedName, $movedThumbnailName, (int)$f['size'],
                    $movedThumbnailName !== null ? (int)$thumbnailFile['size'] : null);
                koshopAutoAcceptChat($c, $sellerName, $operatorId);
                $payload = array(
                    'koshopType' => $type, 'url' => $base . '/' . $storedName, 'thumbnailUrl' => $thumbUrl,
                    'fileName' => $fileName, 'mimeType' => $mime, 'size' => (int)$f['size'],
                    'text' => $type === 'image' ? '图片' : '视频'
                );
                $m = new erLhcoreClassModelmsg();
                $m->chat_id = $id;
                $m->user_id = $operatorId;
                $m->name_support = $sellerName;
                $m->time = time();
                $m->msg = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                $m->saveThis();
                koshopPersistSellerReply($c, $m, 'media', true);
                // This transition shares the same PDO transaction as the message.
                koshopMarkMediaUploadAttached($db, $uploadId);
                $uploadAttached = true;
                return array('ok' => true, 'message' => koshopMessageItem($m, $c));
            }, koshopSellerReplyAuthorizer($c, $operatorId));
            // A duplicate idempotency key returns the prior result without running
            // the callback; its unused manifest must not accumulate.
            if (!$uploadAttached) {
                koshopDeleteMediaUploadManifest($db, $uploadId, $dir);
            } else {
                // The DB transaction has committed; attached media no longer needs a cleanup guard.
                koshopRemoveMediaUploadGuard($dir, $uploadId);
            }
        } catch (Throwable $e) {
            if (!koshopRecoverFailedMediaUpload($db, $dir, $uploadId)) {
                error_log('[koshopchat] Media upload recovery deferred for manifest ' . $uploadId);
            }
            if ($e instanceof KoshopMediaStorageException) {
                $failure = koshopMediaUploadFailure($e, true);
                throw new KoshopIdempotencyException($failure['status'], $failure['message']);
            }
            throw $e;
        }
        out($response);
    }

    if ($action === 'cards' && $_SERVER['REQUEST_METHOD'] === 'POST') {
        $b = body();
        $requestId = koshopRequireIdempotencyKey($b['requestId'] ?? '');
        unset($b['requestId']);
        if (!in_array($b['koshopType'] ?? '', array('product_card', 'order_card'), true)) throw new Exception('卡片类型无效');
        $cardIntent=koshopSellerCardIntent($b);
        if($cardIntent===null)throw new KoshopIdempotencyException(422,'卡片编号无效');
        $orderProof = koshopSellerOrderProofForCard($b);
        // The BFF's internal authorization evidence must never reach the
        // message payload, nor change stable pre-upgrade request fingerprints.
        unset($b['koshopOrderAuthorization']);
        $sellerName = koshopOperatorDisplayName($operatorId);
        $hashPayload = $b;
        unset($hashPayload['sellerName'], $hashPayload['sellerAvatar']);
        $payloadHash = koshopSellerReplyPayloadHash('card', $hashPayload);
        $response = koshopExecuteIdempotentSellerReply($id, 'card', $requestId, $payloadHash, function () use ($c, $id, $b, $sellerName, $operatorId) {
            koshopAutoAcceptChat($c, $sellerName, $operatorId);
            $m = new erLhcoreClassModelmsg();
            $m->chat_id = $id;
            $m->user_id = $operatorId;
            $m->name_support = $sellerName;
            $m->time = time();
            $m->msg = json_encode($b, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
            $m->saveThis();
            koshopPersistSellerReply($c, $m, 'card', true);
            return array('ok' => true, 'message' => koshopMessageItem($m, $c));
        }, koshopSellerReplyAuthorizer($c, $operatorId, $orderProof),$cardIntent);
        out($response);
    }

    if ($action === 'messages' && $_SERVER['REQUEST_METHOD'] === 'POST') {
        $b = body();
        $requestId = koshopRequireIdempotencyKey($b['requestId'] ?? '');
        $contentValue=$b['content']??null;
        if (!is_string($contentValue)||trim($contentValue)==='')
            out(array('ok'=>false,'message'=>'消息内容必须为非空文本'),422);
        $content=trim($contentValue);

        $sellerName = koshopOperatorDisplayName($operatorId);
        $sellerAvatar = trim((string)($b['sellerAvatar'] ?? ''));
        $payloadHash = koshopSellerReplyPayloadHash('text', array('content' => $content));

        $response = koshopExecuteIdempotentSellerReply($id, 'text', $requestId, $payloadHash, function () use ($c, $id, $content, $sellerName, $sellerAvatar, $operatorId) {
            // Auto-accept, message insertion, read cursor and idempotency result
            // share the same PDO transaction.
            koshopAutoAcceptChat($c, $sellerName, $operatorId);
            $m = new erLhcoreClassModelmsg();
            $m->chat_id = $id;
            $m->user_id = $operatorId;
            $m->name_support = $sellerName;
            $m->time = time();
            $m->msg = $content;
            // The message kind is trusted server metadata, not content that a
            // sender can type into a normal text message.
            $m->meta_msg = '{"koshopMessageKind":"text"}';
            $m->saveThis();
            koshopPersistSellerReply($c, $m, 'text', true);
            return array('ok' => true, 'message' => koshopMessageItem($m, $c, $sellerAvatar));
        }, koshopSellerReplyAuthorizer($c, $operatorId));
        out($response);
    }

    if ($action === 'messages') {
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
            header('Allow: GET');
            out(array('ok' => false, 'message' => '消息历史接口仅支持 GET'), 405);
        }
        // GET is deliberately read-only: it must not auto-accept a queued chat or change unread state.
        $page=koshopParseMessagePageRequest($_GET);
        if(!$page['ok'])out(array('ok'=>false,'message'=>$page['message']),400);
        $limit=$page['limit'];$mode=$page['mode'];
        $params=array('filter'=>array('chat_id'=>$id),'limit'=>$limit+1);
        if($mode==='newer'){
            $params['filtergt']=array('id'=>$page['afterId']);
            $params['sort']='id ASC';
        }else{
            if($mode==='older')$params['filterlt']=array('id'=>$page['beforeId']);
            $params['sort']='id DESC';
        }

        $rows = erLhcoreClassModelmsg::getList($params);
        // A shop/owner/role transfer while loading a page must not serialize
        // the previous authority's messages or pagination metadata.
        $c = koshopSellerRequireCurrentReadChat($id,$operatorId);
        $hasMore = count($rows) > $limit;
        $rows = array_slice($rows, 0, $limit);
        if ($mode !== 'newer') {
            $rows = array_reverse($rows);
        }

        $items = array();
        foreach ($rows as $message) {
            $items[] = koshopMessageItem($message, $c);
        }

        $firstId = $items ? (int)$items[0]['id'] : null;
        $lastId = $items ? (int)$items[count($items) - 1]['id'] : 0;
        $nextAfterId = $mode === 'newer' ? max($page['afterId'], $lastId) : $lastId;

        out(array(
            'ok' => true,
            'items' => $items,
            'pagination' => array(
                'mode' => $mode,
                'limit' => $limit,
                'hasOlder' => $mode === 'newer' ? false : $hasMore,
                'hasMore' => $mode === 'newer' ? $hasMore : false,
                'nextBeforeId' => $mode === 'newer' ? null : $firstId,
                'nextAfterId' => $nextAfterId
            )
        ));
    }

    if ($action === 'read') {
        // Reading a URL must not accept the chat or mark messages as read.
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
            header('Allow: POST');
            out(array('ok' => false, 'message' => '标记已读仅支持 POST'), 405);
        }
        $raw = file_get_contents('php://input', false, null, 0, 4097);
        if (is_string($raw) && strlen($raw)>4096) out(array('ok'=>false,'message'=>'请求内容过大'),413);
        if (!is_string($raw)) out(array('ok'=>false,'message'=>'无法读取请求内容'),400);
        $payload = trim($raw)==='' ? array() : json_decode($raw,true);
        if (!is_array($payload) || (trim($raw)!=='' && substr(ltrim($raw),0,1)!=='{')) out(array('ok'=>false,'message'=>'请求内容必须为有效的 JSON 对象'),400);
        $requestedId = null;
        if (array_key_exists('messageId',$payload)) {
            $value=$payload['messageId'];
            if ((!is_string($value)&&!is_int($value)) || preg_match('/^[1-9][0-9]*$/D',(string)$value)!==1
                || filter_var($value,FILTER_VALIDATE_INT,array('options'=>array('min_range'=>1)))===false) {
                out(array('ok'=>false,'message'=>'消息 ID 无效'),400);
            }
            $requestedId=(int)$value;
        }
        $db=ezcDbInstance::get();
        if ($db->inTransaction()) throw new RuntimeException('Seller read transaction state is invalid');
        try {
            if ($db->beginTransaction() !== true || !$db->inTransaction())
                throw new KoshopIdempotencyException(503,'已读状态事务未启动，请稍后重试。');
            koshopSellerReplyAuthorizer($c,$operatorId)($db);
            $latest=$db->prepare('SELECT id FROM lh_msg WHERE chat_id=? ORDER BY id DESC LIMIT 1');
            if ($latest === false || $latest->execute(array((int)$c->id)) !== true)
                throw new KoshopIdempotencyException(503,'消息最新状态暂不可用，请稍后重试。');
            $latestValue=$latest->fetchColumn();
            if ($latestValue === false && $latest->errorCode() !== null && $latest->errorCode() !== '00000')
                throw new KoshopIdempotencyException(503,'消息最新状态暂不可用，请稍后重试。');
            $lastId=$latestValue===false?0:(int)$latestValue;
            // Older clients omit messageId; retain their legacy latest-read behavior.
            $visibleId=$requestedId === null ? $lastId : $requestedId;
            if ($requestedId !== null) {
                $own=$db->prepare('SELECT id FROM lh_msg WHERE chat_id=? AND id=? LIMIT 1');
                if ($own === false || $own->execute(array((int)$c->id,$visibleId)) !== true)
                    throw new KoshopIdempotencyException(503,'消息归属查询暂不可用，请稍后重试。');
                $ownedId=$own->fetchColumn();
                if ($ownedId===false && $own->errorCode() !== null && $own->errorCode() !== '00000')
                    throw new KoshopIdempotencyException(503,'消息归属查询暂不可用，请稍后重试。');
                if ($ownedId===false) throw new KoshopIdempotencyException(400,'消息 ID 不属于当前会话');
            }
            $markAll=$visibleId >= $lastId;
            koshopAutoAcceptChat($c, koshopOperatorDisplayName($operatorId), $operatorId);

            // Do not clear unread indicators for messages that arrived after
            // the seller's displayed snapshot or call native markAsRead.
            if ($markAll) {
                try {
                    if (method_exists('erLhcoreClassChat', 'markAsRead')) erLhcoreClassChat::markAsRead($c);
                } catch (Throwable $e) {
                    error_log('[koshopchat] LHC markAsRead failed; applying user_status fallback');
                    try {
                        $c->user_status = 1;
                        $c->updateThis(array('update'=>array('user_status')));
                    } catch (Throwable $fallbackError) {
                        error_log('[koshopchat] Failed to persist user_status fallback after read');
                    }
                }
            }
            try {
                koshopMarkSellerRead($c,$visibleId,$markAll);
            } catch (Throwable $e) {
                error_log('[koshopchat] Failed to advance seller read cursor on explicit read');
                throw $e;
            }
            if ($markAll) {
                try {
                    $c->user_status = 1;
                    foreach (array('has_unread_messages', 'has_unread_op_messages') as $property) {
                        try { $c->$property = 0; } catch (Throwable $propertyError) {}
                    }
                    $c->updateThis(array('update'=>array('user_status','has_unread_messages','has_unread_op_messages')));
                } catch (Throwable $e) {
                    error_log('[koshopchat] Failed to persist legacy unread flags after explicit read');
                    throw $e;
                }
            }
            $verifiedColumns=array('chat_variables','user_status');
            if($markAll)$verifiedColumns=array_merge($verifiedColumns,array('has_unread_messages','has_unread_op_messages'));
            koshopConfirmSellerChatState($c,$verifiedColumns);
            if ($db->commit() !== true)
                throw new KoshopIdempotencyException(503,'已读状态提交未确认，请稍后重试。');
        } catch(Throwable $e) {
            try {
                if ($db->inTransaction() && $db->rollBack() !== true)
                    error_log('[koshopchat] Seller read rollback could not be confirmed');
            } catch (Throwable $rollbackError) {
                error_log('[koshopchat] Seller read rollback failed; original error retained');
            }
            throw $e;
        }
        out(array('ok' => true));
    }

    if ($action === 'star' || $action === 'pin') {
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
            header('Allow: POST');
            out(array('ok' => false, 'message' => '请求方法不支持'), 405);
        }
        $raw = file_get_contents('php://input', false, null, 0, 4097);
        if (is_string($raw) && strlen($raw) > 4096) out(array('ok' => false, 'message' => '请求内容过大'), 413);
        if (!is_string($raw)) out(array('ok' => false, 'message' => '无法读取请求内容'), 400);
        $payload = trim($raw) === '' ? array() : json_decode($raw, true);
        if (!is_array($payload) || (trim($raw) !== '' && substr(ltrim($raw), 0, 1) !== '{')) {
            out(array('ok' => false, 'message' => '请求内容必须为有效的 JSON 对象'), 400);
        }
        if (array_key_exists('value', $payload)
            && (!is_scalar($payload['value']) || $payload['value'] === '' || filter_var($payload['value'], FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) === null)) {
            out(array('ok' => false, 'message' => '标记值无效'), 400);
        }
        $update = koshopPersistAuthorizedConversationFlag(ezcDbInstance::get(), (int)$c->id, $action, $payload,
            koshopSellerReplyAuthorizer($c, $operatorId));
        out(array('ok' => true, 'value' => $update['value']));
    }

} catch (Throwable $e) {
    // out() owns the final status. Setting it separately first would be
    // overwritten by its default 200, even for definitive authorization
    // denial and unconfirmed transactions.
    if ($e instanceof KoshopIdempotencyException) {
        out(array('ok' => false, 'message' => $e->getMessage()), $e->httpStatus);
    }
    // Unexpected storage/runtime exceptions can contain SQL or customer
    // data. Keep the diagnostic generic at the JSON/HTTP boundary.
    error_log('[koshopchat] Unexpected seller API failure');
    out(array('ok' => false, 'message' => '客服服务暂不可用，请稍后重试。'), 500);
}

out(array('ok' => false, 'message' => '接口不存在'), 404);

