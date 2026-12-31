<?php

class KoshopPublicIdempotencyException extends RuntimeException {
    public int $httpStatus;
    public function __construct(int $httpStatus, string $message) {
        parent::__construct($message);
        $this->httpStatus = $httpStatus;
    }
}

class KoshopPublicIdempotencyReplay extends RuntimeException {
    public array $response;
    public function __construct(array $response) {
        parent::__construct('Public chat request already committed');
        $this->response = $response;
    }
}

function koshopPublicRequireIdempotencyKey($value) {
    if (!is_string($value)||!preg_match('/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/D', $value)) {
        throw new KoshopPublicIdempotencyException(400, '发送请求缺少有效的请求 ID，请刷新页面后重试。');
    }
    return $value;
}

function koshopPublicIdempotencyAction($kind) {
    $actions = array('text' => 'public_text', 'card' => 'public_card', 'media' => 'public_media');
    if (!is_string($kind)||!isset($actions[$kind])) throw new KoshopPublicIdempotencyException(400, '发送类型无效。');
    return $actions[$kind];
}

function koshopPublicCanonicalPayload($value) {
    if (!is_array($value)) return $value;
    if (array_is_list($value)) return array_map('koshopPublicCanonicalPayload', $value);
    ksort($value, SORT_STRING);
    foreach ($value as $key => $item) $value[$key] = koshopPublicCanonicalPayload($item);
    return $value;
}

function koshopPublicIdempotencyPayloadHash($kind, $payload) {
    $canonical = koshopPublicCanonicalPayload(array('kind' => (string)$kind, 'payload' => $payload));
    return hash('sha256', json_encode($canonical, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));
}

function koshopPublicIdempotencyMissingTable(Throwable $e) {
    $errorInfo = $e instanceof PDOException ? ($e->errorInfo ?? array()) : array();
    return (string)($errorInfo[0] ?? '') === '42S02'
        || (int)($errorInfo[1] ?? 0) === 1146
        || stripos($e->getMessage(), 'no such table') !== false;
}



/** Accept only canonical positive database message IDs without coercion. */
function koshopPublicLedgerMessageId($value) {
    if (is_int($value)) return $value > 0 ? (string)$value : null;
    if (!is_string($value) || !preg_match('/^[1-9][0-9]*$/D',$value)) return null;
    $max=(string)PHP_INT_MAX;
    return strlen($value)>strlen($max)||(strlen($value)===strlen($max)&&strcmp($value,$max)>0) ? null : $value;
}
function koshopPublicLedgerResponseId($response) {
    if (!is_array($response) || ($response['ok']??null)!==true || !is_array($response['message']??null)) return null;
    return koshopPublicLedgerMessageId($response['message']['id']??null);
}
function koshopPublicLedgerStoredResponse($record) {
    $response=json_decode($record['response_json'],true,512,JSON_BIGINT_AS_STRING);
    $expected=koshopPublicLedgerMessageId($record['message_id']??null);
    if ($expected===null || koshopPublicLedgerResponseId($response)!==$expected) return null;
    return $response;
}
// A cached response must resolve to a real buyer message in this conversation,
// even if a damaged ledger contains a matching but foreign message ID.
function koshopPublicLedgerOwnsMessage($row,$chatId) {
    return is_array($row) && koshopPublicLedgerMessageId($row['message_chat_id']??null)===(string)(int)$chatId
        && in_array($row['message_user_id']??null,array(0,'0'),true);
}
function koshopPublicLedgerLookupMessage(PDO $db,$messageId,$chatId) {
    $stmt=$db->prepare('SELECT chat_id AS message_chat_id,user_id AS message_user_id FROM lh_msg WHERE id=? LIMIT 1');
    $stmt->execute(array((int)$messageId));
    return koshopPublicLedgerOwnsMessage($stmt->fetch(PDO::FETCH_ASSOC),$chatId);
}
function koshopPublicIdempotencyStatus(PDO $db, $chatId, $kind, $requestId, $sessionHash = null) {
    $action = koshopPublicIdempotencyAction($kind);
    $requestId = koshopPublicRequireIdempotencyKey($requestId);
    try {
        if ($sessionHash !== null) {
            // In the HTTP path, authorization and ledger status come from one
            // current DB snapshot. A rotated hash cannot see cached content
            // (or even whether a request exists) after the entrance check.
            $stmt = $db->prepare(
                'SELECT c.hash AS session_hash, i.request_id AS match_request_id, i.message_id, i.response_json, m.chat_id AS message_chat_id, m.user_id AS message_user_id ' .
                'FROM lh_chat c LEFT JOIN lh_koshop_message_idempotency i ' .
                'ON i.chat_id = c.id AND i.action = ? AND i.request_id = ? LEFT JOIN lh_msg m ON m.id=i.message_id WHERE c.id = ? LIMIT 1'
            );
            if ($stmt === false || $stmt->execute(array($action,$requestId,(int)$chatId)) !== true)
                throw new KoshopPublicIdempotencyException(503,'发送结果查询暂不可用，请稍后重试。');
            $record = $stmt->fetch(PDO::FETCH_ASSOC);
            if ($record === false && $stmt->errorCode() !== null && $stmt->errorCode() !== '00000')
                throw new KoshopPublicIdempotencyException(503,'发送结果查询暂不可用，请稍后重试。');
            if (!is_array($record) || !is_string($sessionHash) || $sessionHash === ''
                || !hash_equals((string)($record['session_hash'] ?? ''),$sessionHash)) {
                throw new KoshopPublicIdempotencyException(403,'会话无效');
            }
            if ($record['match_request_id'] === null) return array('status'=>'not_found');
        } else {
            // Internal ledger verification helpers use this branch; the
            // public route always provides the validated session hash.
            $stmt = $db->prepare(
                'SELECT i.request_id AS match_request_id,i.message_id,i.response_json,m.chat_id AS message_chat_id,m.user_id AS message_user_id FROM lh_koshop_message_idempotency i ' .
                'LEFT JOIN lh_msg m ON m.id=i.message_id WHERE i.chat_id = ? AND i.action = ? AND i.request_id = ? LIMIT 1'
            );
            if ($stmt === false || $stmt->execute(array((int)$chatId, $action, $requestId)) !== true)
                throw new KoshopPublicIdempotencyException(503,'发送结果查询暂不可用，请稍后重试。');
            $record = $stmt->fetch(PDO::FETCH_ASSOC);
            if ($record === false && $stmt->errorCode() !== null && $stmt->errorCode() !== '00000')
                throw new KoshopPublicIdempotencyException(503,'发送结果查询暂不可用，请稍后重试。');
        }
    } catch (Throwable $e) {
        if (koshopPublicIdempotencyMissingTable($e)) {
            throw new KoshopPublicIdempotencyException(503, '消息发送保护尚未初始化，请先完成客服数据库升级。');
        }
        throw $e;
    }
    if (!is_array($record)) return array('status' => 'not_found');
    // A legacy case-insensitive SQL collation may match a different key.
    // Never acknowledge another request, even when its payload is identical.
    if (!is_string($record['match_request_id']??null)||!hash_equals($record['match_request_id'],$requestId))
        throw new KoshopPublicIdempotencyException(409,'请求 ID 与已保存的发送记录不完全匹配');
    // A compacted receipt is an immutable no-resend fence, never a new
    // attempt and never a fabricated committed message.
    if (($record['response_json']??null)==='{"koshopLedgerArchived":1}') {
        $result=array('status'=>'archived');
        if(koshopPublicLedgerOwnsMessage($record,$chatId)) {
            $id=koshopPublicLedgerMessageId($record['message_id']??null);
            if($id!==null)$result['messageId']=$id;
        }
        return $result;
    }
    if (!is_string($record['response_json']) || $record['response_json'] === '') {
        return array('status' => 'processing');
    }
    $response = koshopPublicLedgerStoredResponse($record);
    if ($response === null || !koshopPublicLedgerOwnsMessage($record,$chatId)) {
        throw new RuntimeException('Stored public message idempotency response is invalid');
    }
    return array('status' => 'committed', 'message' => $response['message']);
}

/** Lock the current chat and verify the supplied session before send/replay. */
function koshopPublicReplyAuthorizer($chat, $sessionHash, $verifiedOrderUserId = '') {
    return function (PDO $db) use ($chat, $sessionHash, $verifiedOrderUserId) {
        if (!$db->inTransaction()) throw new KoshopPublicIdempotencyException(503, '消息发送事务状态异常，请稍后重试。');
        $lock = $db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql' ? ' FOR UPDATE' : '';
        $stmt = $db->prepare('SELECT * FROM lh_chat WHERE id = ? LIMIT 1' . $lock);
        if ($stmt === false || $stmt->execute(array((int)$chat->id)) !== true)
            throw new KoshopPublicIdempotencyException(503,'会话授权暂不可用，请稍后重试。');
        $row = $stmt->fetch(PDO::FETCH_ASSOC);
        if ($row === false && $stmt->errorCode() !== null && $stmt->errorCode() !== '00000')
            throw new KoshopPublicIdempotencyException(503,'会话授权暂不可用，请稍后重试。');
        if (!is_array($row) || !is_string($sessionHash) || $sessionHash === ''
            || !hash_equals((string)($row['hash'] ?? ''), $sessionHash)) {
            throw new KoshopPublicIdempotencyException(403, '会话无效');
        }
        if ($verifiedOrderUserId !== '') {
            $state = koshopPublicOrderRowIdentity($row);
            if (!$state['allowed'] || $state['id'] !== $verifiedOrderUserId
                || koshopPublicCanonicalIdentity($state['variables']['koshop_user_id'] ?? null) !== $verifiedOrderUserId
                || !in_array($state['variables']['koshop_identity_verified'] ?? null, array(1,'1'), true)) {
                throw new KoshopPublicIdempotencyException(403, '订单不属于当前买家或会话身份已变更');
            }
        }
        // Refresh before each write and hold the row lock through commit.
        $chat->setState($row);
    };
}


/** A card retry is the same selected item, not the latest mutable title/price. */
function koshopPublicCardIntent($payload) {
    if (!is_array($payload)) return null;
    $type=$payload['koshopType']??null;
    if ($type!=='product_card'&&$type!=='order_card') return null;
    $value=$payload[$type==='product_card'?'productId':'orderId']??null;
    if($type==='order_card'&&!is_string($value))return null;
    if (!is_string($value)&&!is_int($value)) return null;
    $id=(string)$value;
    if($type==='order_card'){
        // User-scoped order APIs address an order by its opaque order_no,
        // not by an internal numeric database ID.
        if(preg_match('/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/D',$id)!==1)return null;
    }elseif(preg_match('/^[1-9][0-9]*$/D',$id)!==1||strlen($id)>20||
        (strlen($id)===20&&strcmp($id,'18446744073709551615')>0))return null;
    return array('type'=>$type,'id'=>$id);
}

function koshopPublicCommittedCardMatches($response,$intent) {
    $message=$response['message']??null;
    return is_array($intent)&&is_array($message)&&($message['sender']??null)==='buyer'&&
        ($message['type']??null)===($intent['type']??null)&&
        koshopPublicCardIntent($message['card']??null)===$intent;
}

/**
 * Recover a previously committed card without depending on the current
 * authoritative product/order metadata. Use the same ledger -> chat lock
 * order and authorizer as the normal send transaction; do not create rows.
 */
function koshopPublicReplayCommittedCard(PDO $db,$chatId,$requestId,$intent,callable $authorize) {
    if ($db->inTransaction()) throw new KoshopPublicIdempotencyException(503,'消息发送事务状态异常，请稍后重试。');
    $requestId=koshopPublicRequireIdempotencyKey($requestId);
    try {
        if ($db->beginTransaction() !== true || !$db->inTransaction())
            throw new KoshopPublicIdempotencyException(503,'消息发送事务未启动，请稍后重试。');
        $lock=$db->getAttribute(PDO::ATTR_DRIVER_NAME)==='mysql'?' FOR UPDATE':'';
        $stmt=$db->prepare('SELECT request_id,message_id,response_json FROM lh_koshop_message_idempotency WHERE chat_id=? AND action=? AND request_id=?'.$lock);
        if ($stmt === false || $stmt->execute(array((int)$chatId,koshopPublicIdempotencyAction('card'),$requestId)) !== true)
            throw new KoshopPublicIdempotencyException(503,'发送结果查询暂不可用，请稍后重试。');
        $existing=$stmt->fetch(PDO::FETCH_ASSOC);
        if ($existing===false && $stmt->errorCode() !== null && $stmt->errorCode() !== '00000')
            throw new KoshopPublicIdempotencyException(503,'发送结果查询暂不可用，请稍后重试。');
        if (!is_array($existing)) {
            if ($db->commit() !== true)
                throw new KoshopPublicIdempotencyException(503,'消息发送提交结果未确认，请刷新后确认发送结果。');
            return null;
        }
        $authorize($db);
        if (!is_string($existing['request_id']??null)||!hash_equals($existing['request_id'],$requestId))
            throw new KoshopPublicIdempotencyException(409,'请求 ID 与已保存的发送记录不完全匹配');
        if (($existing['response_json']??null)==='{"koshopLedgerArchived":1}')
            throw new KoshopPublicIdempotencyException(409,'旧发送回执已归档，请核实历史消息；本次未重发。');
        if (!is_string($existing['response_json'])||$existing['response_json']==='') {
            throw new KoshopPublicIdempotencyException(409,'相同发送请求仍在处理中，请稍后查询发送结果。');
        }
        $cached=koshopPublicLedgerStoredResponse($existing);
        if ($cached===null||!koshopPublicLedgerLookupMessage($db,$existing['message_id'],$chatId)) {
            throw new RuntimeException('Stored public message idempotency response is invalid');
        }
        if (!koshopPublicCommittedCardMatches($cached,$intent)) {
            throw new KoshopPublicIdempotencyException(409,'该请求 ID 已用于不同内容，请重新发送当前内容。');
        }
        $cached['idempotentReplay']=true;
        if ($db->commit() !== true)
            throw new KoshopPublicIdempotencyException(503,'消息发送提交结果未确认，请刷新后确认发送结果。');
        return $cached;
    } catch (Throwable $e) {
        try {
            if ($db->inTransaction() && $db->rollBack() !== true)
                error_log('[koshopchat] Buyer card preflight rollback could not be confirmed');
        } catch (Throwable $rollbackError) {
            error_log('[koshopchat] Buyer card preflight rollback failed; original error retained');
        }
        if (koshopPublicIdempotencyMissingTable($e)) throw new KoshopPublicIdempotencyException(503,'消息发送保护尚未初始化，请先完成客服数据库升级。');
        throw $e;
    }
}

/** Issue a session capability only after the new native chat and its exact
 * identity are persisted and committed. A failed or unconfirmed insert must
 * never return an HTTP success carrying a nonexistent/stale chat ID. */
function koshopPublicCreateSession(PDO $db,$chat,array $identity){
    if($db->inTransaction())throw new KoshopPublicIdempotencyException(503,'会话创建事务暂不可用，请稍后重试。');
    try{
        $hash=$chat->hash??null;
        if(!is_string($hash)||preg_match('/^[0-9a-f]{40}$/D',$hash)!==1)
            throw new RuntimeException('Invalid new session credential');
        $variables=json_encode($identity,JSON_THROW_ON_ERROR);
        $chat->identifier='koshop:'.base64_encode($variables);
        $chat->chat_variables=$variables;
        $expected=array('nick'=>$chat->nick,'status'=>$chat->status,'user_id'=>$chat->user_id,'dep_id'=>$chat->dep_id,'user_status'=>$chat->user_status,'time'=>$chat->time);
        if($db->beginTransaction()!==true||!$db->inTransaction())
            throw new RuntimeException('Could not start chat creation transaction');
        if($chat->saveThis()===false||!$db->inTransaction())
            throw new RuntimeException('Chat creation not confirmed');
        $id=koshopPublicLedgerMessageId($chat->id??null);
        if($id===null)throw new RuntimeException('New chat ID unavailable');
        $stmt=$db->prepare('SELECT hash,chat_variables,nick,status,user_id,dep_id,user_status,time FROM lh_chat WHERE id=? LIMIT 1');
        if(!$stmt||$stmt->execute(array((int)$id))!==true)
            throw new RuntimeException('Could not verify new chat');
        $row=$stmt->fetch(PDO::FETCH_ASSOC);
        if(!is_array($row)||($stmt->errorCode()!==null&&$stmt->errorCode()!=='00000')
            ||!is_string($row['hash']??null)||!hash_equals($hash,$row['hash'])
            ||!is_string($row['chat_variables']??null)||!hash_equals($variables,$row['chat_variables']))
            throw new RuntimeException('New session identity not persisted');
        foreach($expected as $field=>$value){
            $actual=$row[$field]??null;
            if((!is_int($actual)&&!is_string($actual))||(string)$actual!==(string)$value)
                throw new RuntimeException('New chat state not persisted');
        }
        if($db->commit()!==true)throw new RuntimeException('New chat commit not confirmed');
        return array('ok'=>true,'session'=>array('id'=>(int)$id,'hash'=>$hash));
    }catch(Throwable $e){
        try{if($db->inTransaction()&&$db->rollBack()!==true)error_log('[koshopchat] Buyer chat startup rollback unconfirmed');}
        catch(Throwable $rollbackError){error_log('[koshopchat] Buyer chat startup rollback failed');}
        // Never log identity, credential or raw persistence errors.
        error_log('[koshopchat] Buyer chat startup persistence unavailable');
        throw new KoshopPublicIdempotencyException(503,'会话创建结果暂不可用，请稍后重试。');
    }
}

/** Refresh the buyer's LHC online-presence lease on authenticated public API activity.
 * Throttle writes to one per 15 seconds while keeping the 60-second native online window alive.
 */
function koshopPublicTouchSession(PDO $db,$chat,$sessionHash,$now=null){
    if($db->inTransaction())throw new KoshopPublicIdempotencyException(503,'会话在线状态暂不可用，请稍后重试。');
    $chatId=koshopPublicLedgerMessageId($chat->id??null);
    $timestamp=koshopPublicLedgerMessageId($now??time());
    $lastSync=is_int($chat->lsync??null)||(is_string($chat->lsync??null)&&preg_match('/^[0-9]+$/D',(string)$chat->lsync)===1)?(int)$chat->lsync:0;
    if($chatId===null||$timestamp===null||!is_string($sessionHash)||preg_match('/^[0-9a-f]{40}$/D',$sessionHash)!==1)
        throw new KoshopPublicIdempotencyException(503,'会话在线状态暂不可用，请稍后重试。');
    if($lastSync >= $timestamp-15)return $lastSync;
    try{
        $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
        $hashWhere=$driver==='mysql'?'BINARY hash = BINARY ?':'hash = ? COLLATE BINARY';
        $update=$db->prepare('UPDATE lh_chat SET lsync=? WHERE id=? AND '.$hashWhere.' AND COALESCE(lsync,0) <= ?');
        if(!$update||$update->execute(array((int)$timestamp,(int)$chatId,$sessionHash,$timestamp-15))!==true)
            throw new RuntimeException('Could not refresh buyer presence');
        $read=$db->prepare('SELECT lsync FROM lh_chat WHERE id=? AND '.$hashWhere.' LIMIT 1');
        if(!$read||$read->execute(array((int)$chatId,$sessionHash))!==true)
            throw new RuntimeException('Could not verify buyer presence');
        $row=$read->fetch(PDO::FETCH_ASSOC);
        if(!is_array($row)||!is_numeric($row['lsync']??null)||(int)$row['lsync']<$timestamp-60)
            throw new RuntimeException('Buyer presence lease was not persisted');
        $chat->lsync=(int)$row['lsync'];
        return (int)$chat->lsync;
    }catch(Throwable $e){
        error_log('[koshopchat] Buyer online-presence refresh unavailable');
        throw new KoshopPublicIdempotencyException(503,'会话在线状态暂不可用，请稍后重试。');
    }
}

/** Every buyer message kind advances the same native chat projection as text.
 * In the owning locked transaction, confirm the persisted result before the
 * idempotency record can acknowledge a send. No broad native ORM save. */
function koshopPublicPersistBuyerMessageState(PDO $db,$chat,$messageId,$now){
    $chatId=koshopPublicLedgerMessageId($chat->id??null);
    $messageId=koshopPublicLedgerMessageId($messageId);
    $timestamp=koshopPublicLedgerMessageId($now);
    if(!$db->inTransaction()||$chatId===null||$messageId===null||$timestamp===null)
        throw new KoshopPublicIdempotencyException(503,'消息会话状态暂不可用，请稍后重试。');
    $expected=array('last_msg_id'=>(int)$messageId,'time'=>(int)$timestamp,'user_status'=>0,'status'=>1,
        'has_unread_messages'=>1,'has_unread_op_messages'=>1,'last_user_msg_time'=>(int)$timestamp,'pnd_time'=>(int)$timestamp);
    $columns=array_keys($expected);
    try{
        foreach($expected as $column=>$value)$chat->$column=$value;
        if($chat->updateThis(array('update'=>$columns))===false)throw new RuntimeException('Buyer chat state update failed');
        $stmt=$db->prepare('SELECT '.implode(',',$columns).' FROM lh_chat WHERE id=? LIMIT 1');
        if(!$stmt||$stmt->execute(array((int)$chatId))!==true)throw new RuntimeException('Buyer chat state verification failed');
        $row=$stmt->fetch(PDO::FETCH_ASSOC);
        if(!is_array($row)||($stmt->errorCode()!==null&&$stmt->errorCode()!=='00000'))throw new RuntimeException('Buyer chat state unavailable');
        foreach($expected as $column=>$value){
            $actual=$row[$column]??null;
            if((!is_int($actual)&&!is_string($actual))||(string)$actual!==(string)$value)
                throw new RuntimeException('Buyer chat state not persisted');
        }
    }catch(Throwable $e){
        error_log('[koshopchat] Could not persist or verify buyer message projection');
        throw new KoshopPublicIdempotencyException(503,'消息会话状态尚未确认，请稍后重试。');
    }
}

/**
 * Execute inside an existing transaction. The message row, conversation
 * activity, idempotency response and (for media) attached manifest commit
 * together. A replay returns the original response without calling the writer.
 */
function koshopPublicIdempotencyExecuteInTransaction(PDO $db, $chatId, $kind, $requestId, $payloadHash, callable $createResponse, ?callable $authorize = null, $cardIntent = null) {
    if (!$db->inTransaction()) throw new KoshopPublicIdempotencyException(503, '消息发送事务状态异常，请稍后重试。');
    $action = koshopPublicIdempotencyAction($kind);
    $requestId = koshopPublicRequireIdempotencyKey($requestId);
    $driver = $db->getAttribute(PDO::ATTR_DRIVER_NAME);
    try {
        $insertSql = $driver === 'sqlite'
            ? 'INSERT OR IGNORE INTO lh_koshop_message_idempotency (chat_id, action, request_id, payload_hash, message_id, response_json, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?)'
            : 'INSERT IGNORE INTO lh_koshop_message_idempotency (chat_id, action, request_id, payload_hash, message_id, response_json, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?)';
        $now = time();
        $insert = $db->prepare($insertSql);
        $insert->execute(array((int)$chatId, $action, $requestId, (string)$payloadHash, $now, $now));
        $inserted = $insert->rowCount() === 1;

        $lock = $driver === 'mysql' ? ' FOR UPDATE' : '';
        $select = $db->prepare(
            'SELECT request_id, payload_hash, message_id, response_json FROM lh_koshop_message_idempotency ' .
            'WHERE chat_id = ? AND action = ? AND request_id = ?' . $lock
        );
        $select->execute(array((int)$chatId, $action, $requestId));
        $existing = $select->fetch(PDO::FETCH_ASSOC);
        if (!is_array($existing)) throw new RuntimeException('Could not read public message idempotency record');
        if ($authorize !== null) $authorize($db);
        if (!is_string($existing['request_id']??null)||!hash_equals($existing['request_id'],$requestId))
            throw new KoshopPublicIdempotencyException(409,'请求 ID 与已保存的发送记录不完全匹配');
        $samePayload=hash_equals((string)$existing['payload_hash'], (string)$payloadHash);
        $matchCardIntent=$kind==='card'&&is_array($cardIntent);
        if (!$samePayload&&!$matchCardIntent) throw new KoshopPublicIdempotencyException(409, '该请求 ID 已用于不同内容，请重新发送当前内容。');
        if (!$inserted) {
            if (($existing['response_json']??null)==='{"koshopLedgerArchived":1}')
                throw new KoshopPublicIdempotencyException(409,'旧发送回执已归档，请核实历史消息；本次未重发。');
            if (!is_string($existing['response_json']) || $existing['response_json'] === '') {
                throw new KoshopPublicIdempotencyException(409, '相同发送请求仍在处理中，请稍后查询发送结果。');
            }
            $cached = koshopPublicLedgerStoredResponse($existing);
            if ($cached === null || !koshopPublicLedgerLookupMessage($db,$existing['message_id'],$chatId)) {
                throw new RuntimeException('Stored public message idempotency response is invalid');
            }
            if ($matchCardIntent&&!koshopPublicCommittedCardMatches($cached,$cardIntent)) throw new KoshopPublicIdempotencyException(409,'该请求 ID 已用于不同内容，请重新发送当前内容。');
            $cached['idempotentReplay'] = true;
            return $cached;
        }

        $response = $createResponse();
        if ($matchCardIntent&&!koshopPublicCommittedCardMatches($response,$cardIntent)) throw new RuntimeException('Created card does not match the selected item');
        $messageId = koshopPublicLedgerResponseId($response);
        if ($messageId === null || !koshopPublicLedgerLookupMessage($db,$messageId,$chatId)) {
            throw new RuntimeException('Public message creation did not return a persisted message');
        }
        $responseJson = json_encode($response, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        $update = $db->prepare(
            'UPDATE lh_koshop_message_idempotency SET message_id = ?, response_json = ?, updated_at = ? ' .
            'WHERE chat_id = ? AND action = ? AND request_id = ?'
        );
        $update->execute(array((int)$messageId, $responseJson, time(), (int)$chatId, $action, $requestId));
        if ($update->rowCount() !== 1) throw new RuntimeException('Could not persist public message idempotency response');
        return $response;
    } catch (Throwable $e) {
        if ($e instanceof KoshopPublicIdempotencyException) throw $e;
        if (koshopPublicIdempotencyMissingTable($e)) {
            throw new KoshopPublicIdempotencyException(503, '消息发送保护尚未初始化，请先将 Live Helper Chat 数据库升级到 DB_VERSION 356。');
        }
        throw $e;
    }
}

function koshopPublicIdempotencyExecute(PDO $db, $chatId, $kind, $requestId, $payloadHash, callable $createResponse, ?callable $authorize = null, $cardIntent = null) {
    if ($db->inTransaction()) throw new KoshopPublicIdempotencyException(503, '消息发送事务状态异常，请稍后重试。');
    // Retain exact request identity independent of client/server clocks.
    // Never erase a possible committed send as a side effect of another send.
    try {
        if ($db->beginTransaction() !== true || !$db->inTransaction()) {
            throw new KoshopPublicIdempotencyException(503, '消息发送事务未启动，请稍后重试。');
        }
        $response = koshopPublicIdempotencyExecuteInTransaction($db, $chatId, $kind, $requestId, $payloadHash, $createResponse, $authorize, $cardIntent);
        if ($db->commit() !== true) {
            throw new KoshopPublicIdempotencyException(503, '消息发送提交结果未确认，请刷新后确认发送结果。');
        }
        return $response;
    } catch (Throwable $e) {
        try {
            if ($db->inTransaction() && $db->rollBack() !== true)
                error_log('[koshopchat] Buyer message rollback could not be confirmed');
        } catch (Throwable $rollbackError) {
            error_log('[koshopchat] Buyer message rollback failed; original send error retained');
        }
        throw $e;
    }
}
