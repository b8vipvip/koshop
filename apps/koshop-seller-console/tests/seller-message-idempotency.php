<?php

function idempotencyCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

class ezcDbInstance {
    public static PDO $db;
    public static function get(): PDO { return self::$db; }
}

$source = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$start = strpos($source, 'class KoshopIdempotencyException');
$end = strpos($source, 'function koshopUnreadCounts(', $start);
idempotencyCheck($start !== false && $end > $start, 'Production idempotency helpers must exist.');
eval(substr($source, $start, $end - $start));

$db = new PDO('sqlite::memory:', null, null, array(PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION));
ezcDbInstance::$db = $db;
$db->exec('CREATE TABLE lh_msg (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, msg TEXT NOT NULL, user_id INTEGER NOT NULL DEFAULT 7)');
$db->exec('CREATE TABLE lh_koshop_message_idempotency (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    request_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    message_id INTEGER NOT NULL DEFAULT 0,
    response_json TEXT DEFAULT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(chat_id, action, request_id)
)');

idempotencyCheck(
    koshopSellerReplyPayloadHash('text', array('b' => 2, 'a' => 1))
        === koshopSellerReplyPayloadHash('text', array('a' => 1, 'b' => 2)),
    'Payload hashing must not depend on associative key order.'
);
idempotencyCheck(
    koshopRequireIdempotencyKey('4f62e5bb-7b37-4c7a-90c0-2d90d7a8f0b1') === '4f62e5bb-7b37-4c7a-90c0-2d90d7a8f0b1',
    'A UUID request key must be accepted.'
);
try {
    koshopRequireIdempotencyKey('bad');
    throw new RuntimeException('Invalid request IDs must be rejected.');
} catch (KoshopIdempotencyException $e) {
    idempotencyCheck($e->httpStatus === 400, 'Invalid request IDs must return HTTP 400.');
}

$payloadHash = koshopSellerReplyPayloadHash('text', array('content' => '同一条消息'));
$requestId = '4f62e5bb-7b37-4c7a-90c0-2d90d7a8f0b1';
$created = 0;
$create = function () use ($db, &$created) {
    ++$created;
    $stmt = $db->prepare('INSERT INTO lh_msg (chat_id, msg) VALUES (?, ?)');
    $stmt->execute(array(44, '同一条消息'));
    $messageId = (int)$db->lastInsertId();
    return array('ok' => true, 'message' => array('id' => $messageId, 'content' => '同一条消息'));
};

$first = koshopExecuteIdempotentSellerReply(44, 'text', $requestId, $payloadHash, $create);
idempotencyCheck($created === 1 && (int)$first['message']['id'] === 1, 'The first request must create exactly one message.');
$replay = koshopExecuteIdempotentSellerReply(44, 'text', $requestId, $payloadHash, function () use (&$created) {
    ++$created;
    throw new RuntimeException('A replay must not execute the message callback.');
});
idempotencyCheck($created === 1, 'A replay must not create a second message.');
idempotencyCheck(!empty($replay['idempotentReplay']) && (int)$replay['message']['id'] === 1,
    'A replay must return the original persisted response.');
idempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn() === 1,
    'Only one LHC message may exist for a repeated request ID.');

try {
    koshopExecuteIdempotentSellerReply(44, 'text', $requestId,
        koshopSellerReplyPayloadHash('text', array('content' => '不同内容')), $create);
    throw new RuntimeException('Reusing a key for different content must fail.');
} catch (KoshopIdempotencyException $e) {
    idempotencyCheck($e->httpStatus === 409, 'A request-key payload mismatch must return HTTP 409.');
}
idempotencyCheck($created === 1, 'A conflicting payload must not run the create callback.');

$retryAfterRollback = '7ac2c9f4-54f0-4a15-9b80-1e0e1d0a6c31';
$rollbackHash = koshopSellerReplyPayloadHash('card', array('productId' => 88));
try {
    koshopExecuteIdempotentSellerReply(44, 'card', $retryAfterRollback, $rollbackHash, function () use ($db) {
        $db->exec("INSERT INTO lh_msg (chat_id, msg) VALUES (44, 'must roll back')");
        throw new RuntimeException('synthetic message persistence failure');
    });
    throw new RuntimeException('A failed create callback must propagate.');
} catch (RuntimeException $e) {
    idempotencyCheck($e->getMessage() === 'synthetic message persistence failure',
        'The original message persistence error must propagate.');
}
idempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn() === 1,
    'Message insertion must roll back when the idempotency transaction fails.');
idempotencyCheck((int)$db->query("SELECT COUNT(*) FROM lh_koshop_message_idempotency WHERE request_id = '$retryAfterRollback'")->fetchColumn() === 0,
    'The idempotency reservation must roll back with the message.');

$retried = koshopExecuteIdempotentSellerReply(44, 'card', $retryAfterRollback, $rollbackHash, $create);
idempotencyCheck($created === 2 && (int)$retried['message']['id'] === 2,
    'A rolled-back request ID must be reusable and create exactly one message.');

$missingDb = new PDO('sqlite::memory:', null, null, array(PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION));
ezcDbInstance::$db = $missingDb;
try {
    koshopExecuteIdempotentSellerReply(44, 'text', 'd29b57c2-94c5-4f03-bc6b-4d8a8c6b6c13', $payloadHash, $create);
    throw new RuntimeException('Missing idempotency storage must fail closed.');
} catch (KoshopIdempotencyException $e) {
    idempotencyCheck($e->httpStatus === 503, 'Missing idempotency migration must return HTTP 503.');
}

echo "PASS seller send idempotency: replay, payload conflict, transaction rollback, retry and fail-closed migration.\n";


ezcDbInstance::$db = $db;
$mediaRequestId = 'media-rollback-request-0001';
$mediaPayloadHash = koshopSellerReplyPayloadHash('media', array('fileHash' => 'synthetic-media-hash'));
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/media-upload-reconciliation.php';
$db->exec('CREATE TABLE lh_koshop_media_uploads (
    id INTEGER PRIMARY KEY AUTOINCREMENT, upload_id TEXT NOT NULL UNIQUE, chat_id INTEGER NOT NULL,
    request_id TEXT NOT NULL, file_name TEXT NOT NULL, thumbnail_name TEXT DEFAULT NULL,
    state INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
)');
$mediaDir = sys_get_temp_dir() . '/koshop-media-rollback-' . bin2hex(random_bytes(6));
if (!mkdir($mediaDir, 0700)) throw new RuntimeException('Could not create media rollback fixture');
$mediaName = bin2hex(random_bytes(20)) . '.jpg';
$mediaPath = $mediaDir . '/' . $mediaName;
$mediaUploadId = koshopRegisterMediaUpload($db, 44, $mediaRequestId, $mediaName, null, null, $mediaDir);
try {
    try {
        koshopExecuteIdempotentSellerReply(44, 'media', $mediaRequestId, $mediaPayloadHash, function () use ($db, $mediaPath, $mediaUploadId) {
            file_put_contents($mediaPath, 'synthetic uploaded media');
            $stmt = $db->prepare('INSERT INTO lh_msg (chat_id, msg) VALUES (?, ?)');
            $stmt->execute(array(44, 'media message'));
            koshopMarkMediaUploadAttached($db, $mediaUploadId);
            throw new RuntimeException('synthetic media transaction failure');
        });
        throw new RuntimeException('A failed media transaction must propagate.');
    } catch (RuntimeException $e) {
        idempotencyCheck($e->getMessage() === 'synthetic media transaction failure',
            'The original media transaction failure must propagate.');
        idempotencyCheck(koshopRecoverFailedMediaUpload($db, $mediaDir, $mediaUploadId), 'Known rollback must recover the pending manifest.');
    }
    idempotencyCheck(!file_exists($mediaPath), 'A media file created before transaction rollback must be removed.');
    idempotencyCheck(koshopMediaUploadState($db, $mediaUploadId) === null, 'Recovered rollback must remove the manifest.');
} finally {
    foreach (glob($mediaDir . '/{,.}*', GLOB_BRACE) ?: array() as $path) {
        if (is_file($path) || is_link($path)) @unlink($path);
    }
    @rmdir($mediaDir);
}
idempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn() === 2,
    'The failed media message must roll back without disturbing committed messages.');
idempotencyCheck((int)$db->query("SELECT COUNT(*) FROM lh_koshop_message_idempotency WHERE request_id = '$mediaRequestId'")->fetchColumn() === 0,
    'The failed media idempotency reservation must roll back.');

$secondTextRequestId = 'a5f87b1d-6c91-4d13-9f20-5e2a7b3c4d51';
$secondSameText = koshopExecuteIdempotentSellerReply(44, 'text', $secondTextRequestId, $payloadHash, $create);
idempotencyCheck($created === 3 && (int)$secondSameText['message']['id'] === 3,
    'A new request ID with identical text must create a second intentional message.');

$crossActionCardHash = koshopSellerReplyPayloadHash('card', array('productId' => 99));
$crossActionCard = koshopExecuteIdempotentSellerReply(44, 'card', $requestId, $crossActionCardHash, $create);
idempotencyCheck($created === 4 && (int)$crossActionCard['message']['id'] === 4,
    'The same request ID in a different action scope must remain independent.');

$textStatus = koshopGetSellerReplyStatus(44, 'text', $requestId);
$cardStatus = koshopGetSellerReplyStatus(44, 'card', $requestId);
$missingStatus = koshopGetSellerReplyStatus(44, 'text', 'a5f87b1d-6c91-4d13-9f20-5e2a7b3c4d52');
idempotencyCheck($textStatus['status'] === 'committed' && (int)$textStatus['message']['id'] === 1,
    'Status lookup must return the original text result in its action scope.');
idempotencyCheck($cardStatus['status'] === 'committed' && (int)$cardStatus['message']['id'] === 4,
    'Status lookup must isolate the same request ID across action scopes.');
idempotencyCheck($missingStatus['status'] === 'not_found',
    'Status lookup for an unknown request must return not_found without creating a message.');

$mediaCommitId = 'media-commit-request-0002';
$mediaCommitHash = koshopSellerReplyPayloadHash('media', array('fileHash' => 'committed-media-hash'));
$mediaCreated = 0;
$mediaCreate = function () use ($db, &$mediaCreated) {
    ++$mediaCreated;
    $stmt = $db->prepare('INSERT INTO lh_msg (chat_id, msg) VALUES (?, ?)');
    $stmt->execute(array(44, 'committed media message'));
    $messageId = (int)$db->lastInsertId();
    return array('ok' => true, 'message' => array('id' => $messageId, 'content' => 'committed media message'));
};
$mediaFirst = koshopExecuteIdempotentSellerReply(44, 'media', $mediaCommitId, $mediaCommitHash, $mediaCreate);
$mediaReplay = koshopExecuteIdempotentSellerReply(44, 'media', $mediaCommitId, $mediaCommitHash, function () use (&$mediaCreated) {
    ++$mediaCreated;
    throw new RuntimeException('A committed media replay must not create another message.');
});
idempotencyCheck($mediaCreated === 1 && (int)$mediaFirst['message']['id'] === 5,
    'The first committed media send must create exactly one message.');
idempotencyCheck(!empty($mediaReplay['idempotentReplay']) && (int)$mediaReplay['message']['id'] === 5,
    'A repeated media request must replay its original message.');
idempotencyCheck(koshopGetSellerReplyStatus(44, 'media', $mediaCommitId)['status'] === 'committed',
    'Committed media requests must be discoverable through the status endpoint.');
idempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn() === 5,
    'Distinct request IDs and action scopes must persist only their intentional messages.');


// Use the actual send transaction helper to prove that a permission change
// after request entry cannot create or replay a reply. No external data.
function koshopOperatorCanReadChat($chat, $operatorId) {
    return (int)$chat->user_id === (int)$operatorId || (int)$chat->user_id === 0;
}
function koshopOperatorCanWriteChat($chat, $operatorId) {
    return koshopOperatorCanReadChat($chat, $operatorId) && (int)$chat->status !== 2;
}
$db->exec('CREATE TABLE lh_chat (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, dep_id INTEGER NOT NULL, status INTEGER NOT NULL, chat_variables TEXT)');
$db->exec("INSERT INTO lh_chat VALUES (200, 8, 1, 1, 'fresh')");
$stale = new class {
    public int $id = 200;
    public int $user_id = 7;
    public string $chat_variables = 'stale';
    public function setState(array $row): void { $this->user_id = (int)$row['user_id']; $this->chat_variables = $row['chat_variables']; }
};
$authCalls=0;
$createAuthorized = function () use ($db, &$authCalls, $stale) {
    $authCalls++;
    idempotencyCheck($stale->chat_variables === 'fresh', 'Authorize must refresh the locked conversation, not persist stale variables');
    $stmt=$db->prepare("INSERT INTO lh_msg(chat_id,msg) VALUES(200,'authorized fixture')");
    $stmt->execute();
    return array('ok'=>true,'message'=>array('id'=>(int)$db->lastInsertId()));
};
$authKey='seller-transfer-auth-0001';
$authHash=koshopSellerReplyPayloadHash('text', array('content'=>'authorized fixture'));
$authorization = function(PDO $db) use ($stale) {
    koshopSellerReplyAuthorizer($stale, 7)($db);
};
try {
    koshopExecuteIdempotentSellerReply(200,'text',$authKey,$authHash,$createAuthorized,$authorization);
    throw new RuntimeException('Transfer after request entry must deny seller send');
} catch (KoshopIdempotencyException $e) {
    idempotencyCheck($e->httpStatus===404,'Transferred unreadable chat must be hidden');
}
idempotencyCheck($authCalls===0 && (int)$db->query('SELECT COUNT(*) FROM lh_koshop_message_idempotency WHERE chat_id=200')->fetchColumn()===0,
    'Denied send must roll back reservation without creating a message');
$db->exec('UPDATE lh_chat SET user_id=7 WHERE id=200');
$sent=koshopExecuteIdempotentSellerReply(200,'text',$authKey,$authHash,$createAuthorized,$authorization);
idempotencyCheck($sent['ok'] && $authCalls===1,'Authorized current owner may send');
$db->exec('UPDATE lh_chat SET status=2 WHERE id=200');
try {
    koshopExecuteIdempotentSellerReply(200,'text',$authKey,$authHash,$createAuthorized,$authorization);
    throw new RuntimeException('Read-only closed chat must not replay a cached send');
} catch (KoshopIdempotencyException $e) {
    idempotencyCheck($e->httpStatus===403,'Read-only chat must deny cached reply');
}
$db->exec('UPDATE lh_chat SET status=1,user_id=8 WHERE id=200');
try {
    koshopExecuteIdempotentSellerReply(200,'text',$authKey,$authHash,$createAuthorized,$authorization);
    throw new RuntimeException('Transferred chat must not replay a cached send');
} catch (KoshopIdempotencyException $e) {
    idempotencyCheck($e->httpStatus===404,'Transfer must deny cached reply');
}
idempotencyCheck($authCalls===1 && (int)$db->query('SELECT COUNT(*) FROM lh_msg WHERE chat_id=200')->fetchColumn()===1,
    'Denied replays must not create extra messages');
echo "PASS seller send locks current chat, rejects transferred/closed stale owner and cached replay.\n";

foreach([$authKey,'seller-transfer-auth-missing'] as $lookup){
    try{
        koshopGetSellerReplyStatus(200,'text',$lookup,7);
        throw new RuntimeException('Transferred seller must not learn committed or missing status');
    }catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===404,'Transfer must hide status');}
}
$current=koshopGetSellerReplyStatus(200,'text',$authKey,8);
idempotencyCheck($current['status']==='committed' && $current['message']['id']===$sent['message']['id'],'Current authorized operator retains status reconciliation');
idempotencyCheck(koshopGetSellerReplyStatus(200,'text','seller-transfer-auth-missing',8)['status']==='not_found','Current operator may distinguish missing request');
$db->exec('UPDATE lh_chat SET status=2 WHERE id=200');
idempotencyCheck(koshopGetSellerReplyStatus(200,'text',$authKey,8)['status']==='committed','Read-only operator with read permission may reconcile status');
idempotencyCheck(strpos($source,'koshopGetSellerReplyStatus($id, $kind, $requestId, $operatorId)')!==false,'HTTP status route must pass mapped operator');
echo "PASS seller status authorization uses current owner/department/status snapshot.\n";

$corruptWriterCalls=0;
$badResponses=[
    '{"ok":true,"message":{"id":999}}',
    '{"ok":"true","message":{"id":1}}',
    '{"ok":true,"message":{"id":"01"}}',
    '{"ok":true,"message":{"id":true}}',
    '{"ok":true,"message":{"id":1.0}}',
    '{"ok":true,"message":{"id":"9999999999999999999999999999"}}',
];
$updateCached=$db->prepare("UPDATE lh_koshop_message_idempotency SET response_json=? WHERE chat_id=44 AND action='text' AND request_id=?");
foreach($badResponses as $bad){
    $updateCached->execute([$bad,$requestId]);
    foreach([
        fn()=>koshopGetSellerReplyStatus(44,'text',$requestId),
        function()use($requestId,$payloadHash,&$corruptWriterCalls){
            return koshopExecuteIdempotentSellerReply(44,'text',$requestId,$payloadHash,function()use(&$corruptWriterCalls){$corruptWriterCalls++;return ['ok'=>true,'message'=>['id'=>999]];});
        }
    ] as $lookup){
        try{$lookup();throw new RuntimeException('Invalid ledger was accepted');}
        catch(RuntimeException $e){idempotencyCheck($e->getMessage()==='Stored seller message idempotency response is invalid','Corrupt response must fail closed without replay');}
    }
    idempotencyCheck($db->query("SELECT response_json FROM lh_koshop_message_idempotency WHERE chat_id=44 AND action='text' AND request_id='$requestId'")->fetchColumn()===$bad,'Corrupt reservation must remain; no retry or reconstruction');
}
idempotencyCheck($corruptWriterCalls===0,'Never run the writer on a corrupt replay');
$legacy=$first;$legacy['message']['id']='1';
$updateCached->execute([json_encode($legacy,JSON_THROW_ON_ERROR),$requestId]);
idempotencyCheck(koshopGetSellerReplyStatus(44,'text',$requestId)['message']['id']==='1','Canonical legacy decimal string ID equals the stored numeric ID');
$updateCached->execute([json_encode($first,JSON_THROW_ON_ERROR),$requestId]);
idempotencyCheck(koshopGetSellerReplyStatus(44,'text',$requestId)['message']['id']===1,'Restored valid response is accepted');
$invalidNew='seller-invalid-result-0001';$count=(int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn();
try{
    koshopExecuteIdempotentSellerReply(44,'text',$invalidNew,$payloadHash,function()use($db){
        $db->exec("INSERT INTO lh_msg(chat_id,msg) VALUES(44,'invalid synthetic write')");
        return ['ok'=>true,'message'=>['id'=>true]];
    });
    throw new RuntimeException('Invalid new message accepted');
}catch(RuntimeException $e){idempotencyCheck($e->getMessage()==='Seller message creation did not return a persisted message','Invalid message ID must roll back');}
idempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===$count,'Invalid create result must roll back actual insert');
idempotencyCheck(koshopGetSellerReplyStatus(44,'text',$invalidNew)['status']==='not_found','Invalid create result must not reserve ID forever');
echo "PASS seller cached response identity and strict success validation.\n";

$variablesStart=strpos($source,'function koshopSafeProp(');
$variablesEnd=strpos($source,'function ',strpos($source,'function koshopChatVariables(')+strlen('function '));
eval(substr($source,$variablesStart,$variablesEnd-$variablesStart));
$db->exec("UPDATE lh_chat SET status=1,user_id=8,chat_variables='{\"koshop_user_id\":\"7\",\"koshop_identity_verified\":1}' WHERE id=200");
$registeredProof=['kind'=>'registered','userId'=>'42'];
$writerCalls=0;
$cardWriter=function()use($db,&$writerCalls){
    $writerCalls++;
    $db->exec("INSERT INTO lh_msg(chat_id,msg) VALUES(200,'synthetic card')");
    return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId()]];
};
$cardKey='seller-order-proof-0001';
$cardHash=koshopSellerReplyPayloadHash('card',['orderId'=>'order-1']);
try {
    koshopExecuteIdempotentSellerReply(200,'card',$cardKey,$cardHash,$cardWriter,koshopSellerReplyAuthorizer($stale,8,$registeredProof));
    throw new RuntimeException('Wrong buyer card was accepted');
}catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===403,'Changed buyer scope must deny card before writer');}
idempotencyCheck($writerCalls===0,'Wrong buyer scope cannot call writer');
$registeredProof=['kind'=>'registered','userId'=>'7'];
$cardSent=koshopExecuteIdempotentSellerReply(200,'card',$cardKey,$cardHash,$cardWriter,koshopSellerReplyAuthorizer($stale,8,$registeredProof));
idempotencyCheck($cardSent['ok']&&$writerCalls===1,'Correct locked buyer scope can send');
$db->exec("UPDATE lh_chat SET chat_variables='{\"koshop_user_id\":\"8\",\"koshop_identity_verified\":1}' WHERE id=200");
try{
    koshopExecuteIdempotentSellerReply(200,'card',$cardKey,$cardHash,$cardWriter,koshopSellerReplyAuthorizer($stale,8,$registeredProof));
    throw new RuntimeException('Wrong buyer card replay accepted');
}catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===403,'Replayed card still must check buyer scope');}
$db->exec("UPDATE lh_chat SET chat_variables='{\"koshop_user_id\":\"\",\"koshop_guest_order_ids\":[\"order-1\"]}' WHERE id=200");
$guestProof=['kind'=>'guest','proof'=>'order-1'];$guestKey='seller-order-guest-00001';
$guest=koshopExecuteIdempotentSellerReply(200,'card',$guestKey,$cardHash,$cardWriter,koshopSellerReplyAuthorizer($stale,8,$guestProof));
idempotencyCheck($guest['ok']&&$writerCalls===2,'Exact current guest order proof allows send');
$db->exec("UPDATE lh_chat SET chat_variables='{\"koshop_user_id\":\"\",\"koshop_guest_order_ids\":\"order-1\"}' WHERE id=200");
try{
    koshopExecuteIdempotentSellerReply(200,'card',$guestKey,$cardHash,$cardWriter,koshopSellerReplyAuthorizer($stale,8,$guestProof));
    throw new RuntimeException('Malformed guest proof replay accepted');
}catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===403,'Scalar guest proof must not authorize');}
$db->exec("UPDATE lh_chat SET chat_variables='{\"koshop_user_id\":\"7\",\"koshop_identity_verified\":1,\"koshop_guest_order_ids\":[\"order-1\"]}' WHERE id=200");
try{
    koshopExecuteIdempotentSellerReply(200,'card',$guestKey,$cardHash,$cardWriter,koshopSellerReplyAuthorizer($stale,8,$guestProof));
    throw new RuntimeException('Guest replay after account bind accepted');
}catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===403,'Bound account must not use old guest proof');}
try{koshopSellerOrderProofForCard(['koshopType'=>'order_card','orderId'=>'order-1']);throw new RuntimeException('Missing BFF scope accepted');}
catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===403,'Order card proof required');}
idempotencyCheck(strpos($source,"unset(\$b['koshopOrderAuthorization'])")!==false,'Authorization proof must be stripped from card');
echo "PASS seller order card locks exact current buyer identity/guest proof, including replay.\n";

/* A matching ledger ID alone must not expose a message belonging to another
 * conversation or a buyer/synthetic row. Keep the damaged ledger, never rerun. */
$ownKey='seller-owned-message-0001';
$ownHash=koshopSellerReplyPayloadHash('text',['content'=>'own fixture']);
$ownCalls=0;
$ownCreate=function()use($db,&$ownCalls){
 $ownCalls++;
 $db->exec("INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(44,'own fixture',7)");
 return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId()]];
};
$own=koshopExecuteIdempotentSellerReply(44,'text',$ownKey,$ownHash,$ownCreate);
$realId=$own['message']['id'];
$db->exec("INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(45,'other fixture',7)");
$foreignId=(int)$db->lastInsertId();
$db->exec("INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(44,'buyer fixture',0)");
$buyerId=(int)$db->lastInsertId();
$update=$db->prepare('UPDATE lh_koshop_message_idempotency SET message_id=?,response_json=? WHERE chat_id=44 AND action=? AND request_id=?');
foreach([$foreignId,$buyerId,999999] as $badId){
 $bad=json_encode(['ok'=>true,'message'=>['id'=>$badId,'content'=>'fixture']]);
 $update->execute([$badId,$bad,'text',$ownKey]);
 foreach([
  fn()=>koshopGetSellerReplyStatus(44,'text',$ownKey),
  fn()=>koshopExecuteIdempotentSellerReply(44,'text',$ownKey,$ownHash,$ownCreate)
 ] as $lookup){
  try{$lookup();throw new LogicException('Foreign, buyer or absent message must not be returned');}
  catch(RuntimeException $e){idempotencyCheck($e->getMessage()==='Stored seller message idempotency response is invalid','Wrong message ownership must fail closed');}
 }
 idempotencyCheck($ownCalls===1,'Corrupt ownership must not execute the callback again');
}
$update->execute([$realId,json_encode($own),'text',$ownKey]);
idempotencyCheck(koshopGetSellerReplyStatus(44,'text',$ownKey)['status']==='committed','Actual seller message remains discoverable');
$before=(int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn();
try{
 koshopExecuteIdempotentSellerReply(44,'text','seller-owned-message-0002',$ownHash,function()use($db){
  $db->exec("INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(45,'wrong conversation',7)");
  return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId()]];
 });
 throw new LogicException('Writer must not commit a foreign message');
}catch(RuntimeException $e){idempotencyCheck($e->getMessage()==='Seller message creation did not return a persisted message','Wrong message ownership must roll back');}
idempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===$before,'Foreign write must roll back');
echo "PASS seller ledger rejects foreign, buyer and missing message rows without replaying or losing pending IDs.\\n";


$db->exec("UPDATE lh_chat SET user_id=8,status=1,chat_variables='{\"koshop_user_id\":\"7\",\"koshop_identity_verified\":1}' WHERE id=200");
$originalCard=['koshopType'=>'product_card','productId'=>'42','title'=>'Original','price'=>'1.00'];
$changedCard=['koshopType'=>'product_card','productId'=>'42','title'=>'Changed','price'=>'2.00'];
$intent=['type'=>'product_card','id'=>'42'];$key='seller-stable-card-0001';
$auth=koshopSellerReplyAuthorizer($stale,8);$cardWrites=0;
$make=function($payload)use($db,&$cardWrites) {
    return function()use($payload,$db,&$cardWrites){
        $cardWrites++;
        $db->prepare('INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(200,?,8)')->execute([json_encode($payload)]);
        return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId(),'sender'=>'seller','type'=>$payload['koshopType'],'card'=>$payload]];
    };
};
$firstCard=koshopExecuteIdempotentSellerReply(200,'card',$key,koshopSellerReplyPayloadHash('card',$originalCard),$make($originalCard),$auth);
$replayCard=koshopExecuteIdempotentSellerReply(200,'card',$key,koshopSellerReplyPayloadHash('card',$changedCard),$make($changedCard),$auth,$intent);
idempotencyCheck(!empty($replayCard['idempotentReplay'])&&$replayCard['message']===$firstCard['message']&&$cardWrites===1,'Seller retry of same selected card must return original despite metadata changes');
foreach ([['type'=>'product_card','id'=>'43'],['type'=>'order_card','id'=>'42']] as $different) {
    try{
        koshopExecuteIdempotentSellerReply(200,'card',$key,koshopSellerReplyPayloadHash('card',$changedCard),$make($changedCard),$auth,$different);
        throw new RuntimeException('Different card selection accepted');
    }catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===409,'Different selected item remains a conflict');}
}
$intentional=koshopExecuteIdempotentSellerReply(200,'card','seller-stable-card-0002',koshopSellerReplyPayloadHash('card',$changedCard),$make($changedCard),$auth,$intent);
idempotencyCheck($cardWrites===2&&$intentional['message']['card']===$changedCard,'Intentional different ID creates current card');
$db->exec("UPDATE lh_chat SET user_id=9 WHERE id=200");
try{koshopExecuteIdempotentSellerReply(200,'card',$key,koshopSellerReplyPayloadHash('card',$changedCard),$make($changedCard),$auth,$intent);throw new RuntimeException('Transferred operator replayed card');}
catch(KoshopIdempotencyException $e){idempotencyCheck(in_array($e->httpStatus,[403,404],true),'Transferred operator must be denied');}
$db->exec("UPDATE lh_chat SET user_id=8,status=1 WHERE id=200");
$orderCard=['koshopType'=>'order_card','orderId'=>'7','orderNo'=>'fixture','amount'=>'10.00','statusText'=>'待发货'];
$changedOrder=$orderCard;$changedOrder['statusText']='已发货';
$orderIntent=['type'=>'order_card','id'=>'7'];$orderKey='seller-stable-order-0001';
$orderAuth=koshopSellerReplyAuthorizer($stale,8,['kind'=>'registered','userId'=>'7']);
$order=koshopExecuteIdempotentSellerReply(200,'card',$orderKey,koshopSellerReplyPayloadHash('card',$orderCard),$make($orderCard),$orderAuth,$orderIntent);
$retryOrder=koshopExecuteIdempotentSellerReply(200,'card',$orderKey,koshopSellerReplyPayloadHash('card',$changedOrder),$make($changedOrder),$orderAuth,$orderIntent);
idempotencyCheck($retryOrder['message']===$order['message']&&$cardWrites===3,'Order status change still returns original card');
$db->exec("UPDATE lh_chat SET chat_variables='{\"koshop_user_id\":\"8\",\"koshop_identity_verified\":1}' WHERE id=200");
try{koshopExecuteIdempotentSellerReply(200,'card',$orderKey,koshopSellerReplyPayloadHash('card',$changedOrder),$make($changedOrder),$orderAuth,$orderIntent);throw new RuntimeException('Wrong order buyer replay accepted');}
catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===403,'Changed order scope still denies replay');}
idempotencyCheck($cardWrites===3,'Wrong selection or authority never writes another card');
idempotencyCheck(strpos($source,'koshopSellerReplyAuthorizer($c, $operatorId, $orderProof),$cardIntent)')!==false,'Production card route must pass selected intent and existing locked authorization together');
echo "PASS seller card selected intent replay across mutable metadata and current operator/buyer scope.\n";

foreach ([1234567890123456,true,[],null,' request-id-00000001',"request-id-00000001\n"] as $invalid) {
    try{koshopRequireIdempotencyKey($invalid);throw new RuntimeException('A malformed seller request ID was normalized');}
    catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===400,'Malformed seller ID returns 400');}
}
$caseDb=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
$caseDb->exec('CREATE TABLE lh_msg (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, msg TEXT NOT NULL,user_id INTEGER NOT NULL)');
$caseDb->exec('CREATE TABLE lh_chat (id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,status INTEGER NOT NULL)');
$caseDb->exec("INSERT INTO lh_chat VALUES (7,8,1,1)");
$caseDb->exec("CREATE TABLE lh_koshop_message_idempotency (id INTEGER PRIMARY KEY AUTOINCREMENT,chat_id INTEGER NOT NULL,action TEXT NOT NULL,request_id TEXT COLLATE NOCASE NOT NULL,payload_hash TEXT NOT NULL,message_id INTEGER NOT NULL DEFAULT 0,response_json TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(chat_id,action,request_id))");
ezcDbInstance::$db=$caseDb;
$caseWrites=0;
$caseCreate=function()use($caseDb,&$caseWrites){
    $caseWrites++;
    $caseDb->exec("INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(7,'case fixture',8)");
    return ['ok'=>true,'message'=>['id'=>(int)$caseDb->lastInsertId(),'content'=>'case fixture']];
};
$key='Case-sensitive-seller-01';$alias=strtolower($key);
$caseHash=koshopSellerReplyPayloadHash('text',['content'=>'case fixture']);
koshopExecuteIdempotentSellerReply(7,'text',$key,$caseHash,$caseCreate);
foreach([null,8] as $operator){
    try{koshopGetSellerReplyStatus(7,'text',$alias,$operator);throw new RuntimeException('Another seller key was reported committed');}
    catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===409,'Case-insensitive seller key collision must fail closed');}
}
try{koshopGetSellerReplyStatus(7,'text',$alias,9);throw new RuntimeException('Wrong operator learned request state');}
catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===404,'Authorization precedes collision disclosure');}
try{koshopExecuteIdempotentSellerReply(7,'text',$alias,$caseHash,$caseCreate);throw new RuntimeException('Case alias replayed another seller result');}
catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===409,'Case alias cannot acknowledge or dispatch');}
idempotencyCheck($caseWrites===1&&koshopGetSellerReplyStatus(7,'text',$key,8)['status']==='committed','Exact seller key remains committed');
$replay=koshopExecuteIdempotentSellerReply(7,'text',$key,$caseHash,$caseCreate);
idempotencyCheck(!empty($replay['idempotentReplay'])&&$caseWrites===1,'Exact request still replays');
ezcDbInstance::$db=$db;
echo "PASS exact seller request token and legacy collation collision protection.\n";
foreach ([true,null,0,-1,1.0,' 42','042','+42','1e2','sku-42',"42\n",'18446744073709551616'] as $invalid){
    foreach (['product_card'=>'productId','order_card'=>'orderId'] as $type=>$field)
        idempotencyCheck(koshopSellerCardIntent(['koshopType'=>$type,$field=>$invalid])===null,'Malformed native card ID cannot normalize to selected intent');
}
foreach (['product_card'=>'productId','order_card'=>'orderId'] as $type=>$field)
    idempotencyCheck(koshopSellerCardIntent(['koshopType'=>$type,$field=>'18446744073709551615'])===['type'=>$type,'id'=>'18446744073709551615'],'Exact native uint64 intent remains valid');
echo "PASS strict native card intent.\n";

try{koshopSellerOrderProofForCard(['koshopType'=>'order_card','orderId'=>'7','koshopOrderAuthorization'=>['kind'=>'registered','userId'=>'18446744073709551616']]);throw new RuntimeException('Overflow seller order owner accepted');}
catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===403,'Overflow owner proof fails closed');}


class SellerTxnFaultPDO extends PDO {
    public string $fault='';
    public function beginTransaction(): bool {
        if($this->fault==='begin-false')return false;
        return parent::beginTransaction();
    }
    public function commit(): bool {
        if($this->fault==='commit-false')return false;
        if($this->fault==='committed-false'){parent::commit();return false;}
        return parent::commit();
    }
    public function rollBack(): bool {
        if($this->fault==='rollback-throw')throw new RuntimeException('fixture rollback failed');
        if($this->fault==='rollback-false')return false;
        return parent::rollBack();
    }
    public function fixtureRollback(): bool{return parent::rollBack();}
}

foreach(['begin-false','commit-false','committed-false','rollback-throw','rollback-false'] as $fault){
    $tx=new SellerTxnFaultPDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    ezcDbInstance::$db=$tx;
    $tx->exec('CREATE TABLE lh_msg(id INTEGER PRIMARY KEY AUTOINCREMENT,chat_id INTEGER NOT NULL,user_id INTEGER NOT NULL,msg TEXT NOT NULL)');
    $tx->exec('CREATE TABLE lh_koshop_message_idempotency(id INTEGER PRIMARY KEY AUTOINCREMENT,chat_id INTEGER NOT NULL,action TEXT NOT NULL,request_id TEXT NOT NULL,payload_hash TEXT NOT NULL,message_id INTEGER NOT NULL DEFAULT 0,response_json TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(chat_id,action,request_id))');
    $writes=0;$key='seller-transaction-fixture-123';$hash=koshopSellerReplyPayloadHash('text',['content'=>'fixture']);
    $create=function()use($tx,&$writes,$fault){
        $writes++;
        $tx->exec("INSERT INTO lh_msg(chat_id,user_id,msg) VALUES(7,8,'fixture')");
        if(in_array($fault,['rollback-throw','rollback-false'],true)&&$tx->fault!=='')throw new RuntimeException('original seller persistence error');
        return ['ok'=>true,'message'=>['id'=>(int)$tx->lastInsertId(),'content'=>'fixture']];
    };
    $tx->fault=$fault;
    try{koshopExecuteIdempotentSellerReply(7,'text',$key,$hash,$create);throw new RuntimeException('False transaction result accepted as success');}
    catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===503&&!str_starts_with($fault,'rollback'),'Unconfirmed transaction must be retryable error');}
    catch(RuntimeException $e){idempotencyCheck(str_starts_with($fault,'rollback')&&$e->getMessage()==='original seller persistence error','Rollback error cannot replace the primary failure');}
    if(str_starts_with($fault,'rollback')){
        idempotencyCheck($tx->inTransaction(),'Unconfirmed rollback must remain observable');
        $tx->fixtureRollback();
    }else idempotencyCheck(!$tx->inTransaction(),'Failed begin/commit must leave no active transaction');
    $expected=$fault==='committed-false'?1:0;
    idempotencyCheck((int)$tx->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===$expected,'Only a real commit may persist the message');
    idempotencyCheck((int)$tx->query('SELECT COUNT(*) FROM lh_koshop_message_idempotency')->fetchColumn()===$expected,'Ledger follows the actual transaction result');
    if($fault==='begin-false')idempotencyCheck($writes===0,'Failed begin must not invoke seller mutation');
    $tx->fault='';
    $retry=koshopExecuteIdempotentSellerReply(7,'text',$key,$hash,$create);
    idempotencyCheck((int)$tx->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===1,'Same key retry leaves one durable message');
    if($fault==='committed-false'){
        idempotencyCheck(!empty($retry['idempotentReplay'])&&$writes===1,'Lost commit acknowledgment must replay, not duplicate');
        $tx->fault='commit-false';
        try{koshopExecuteIdempotentSellerReply(7,'text',$key,$hash,$create);throw new RuntimeException('Replay with unconfirmed commit returned success');}
        catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===503,'Replay must verify its read transaction commit');}
    }
    $tx->fault='';
}
ezcDbInstance::$db=$db;
echo "PASS seller false begin/commit, ambiguous commit replay, rollback failure and exact retry.\n";

class SellerStatusFaultDb extends PDO {
    public string $fault='';
    public function __construct(){
        parent::__construct('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[SellerStatusFaultStatement::class,[$this]]);
    }
    public function prepare(string $query,array $options=[]):PDOStatement|false{
        if($this->fault==='prepare-false'&&str_starts_with($query,'SELECT')&&strpos($query,'lh_koshop_message_idempotency')!==false)return false;
        return parent::prepare($query,$options);
    }
}
class SellerStatusFaultStatement extends PDOStatement{
    protected function __construct(private SellerStatusFaultDb $db){}
    private function targeted():bool{return str_starts_with($this->queryString,'SELECT')&&strpos($this->queryString,'lh_koshop_message_idempotency')!==false;}
    public function execute(?array $params=null):bool{
        if($this->targeted()&&$this->db->fault==='execute-false')return false;
        return parent::execute($params);
    }
    public function fetch(int $mode=PDO::FETCH_DEFAULT,int $orientation=PDO::FETCH_ORI_NEXT,int $offset=0):mixed{
        if($this->targeted()&&$this->db->fault==='fetch-error')return false;
        return parent::fetch($mode,$orientation,$offset);
    }
    public function errorCode():?string{
        if($this->targeted()&&$this->db->fault==='fetch-error')return 'HY000';
        return parent::errorCode();
    }
}

$statusDb=new SellerStatusFaultDb();ezcDbInstance::$db=$statusDb;
$statusDb->exec('CREATE TABLE lh_chat(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,status INTEGER NOT NULL)');
$statusDb->exec('CREATE TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER NOT NULL,user_id INTEGER NOT NULL,msg TEXT NOT NULL)');
$statusDb->exec('CREATE TABLE lh_koshop_message_idempotency(id INTEGER PRIMARY KEY AUTOINCREMENT,chat_id INTEGER NOT NULL,action TEXT NOT NULL,request_id TEXT NOT NULL,payload_hash TEXT NOT NULL,message_id INTEGER NOT NULL DEFAULT 0,response_json TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(chat_id,action,request_id))');
$statusDb->exec('INSERT INTO lh_chat VALUES(7,8,1,1)');
$statusKey='seller-status-missing-fixture';
foreach(['execute-false','fetch-error','prepare-false'] as $fault){
    $statusDb->fault=$fault;
    foreach([null,8] as $operatorId){
        try{koshopGetSellerReplyStatus(7,'text',$statusKey,$operatorId);throw new RuntimeException('Unverified seller status returned as missing');}
        catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===503,'Failed status query must not report a missing or unauthorized message');}
    }
}
$statusDb->fault='';
idempotencyCheck(koshopGetSellerReplyStatus(7,'text',$statusKey,8)['status']==='not_found','Verified missing seller status remains distinct');
ezcDbInstance::$db=$db;
echo "PASS seller ledger status prepare/execute/fetch failures remain unavailable.\n";

$acceptStart=strpos($source,'function koshopAutoAcceptChat(');
$acceptEnd=strpos($source,'function koshopSaveChatVariables(',$acceptStart);
idempotencyCheck($acceptStart!==false&&$acceptEnd>$acceptStart,'Actual auto-accept helper exists');
eval(substr($source,$acceptStart,$acceptEnd-$acceptStart));
$operatorSource=file_get_contents(dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/operator-access.php');
$idStart=strpos($operatorSource,'function koshopOperatorNonNegativeId(');
$idEnd=strpos($operatorSource,"\n}\n",$idStart)+2;
eval(substr($operatorSource,$idStart,$idEnd-$idStart));
function verifySellerAcceptanceStorage(PDO $db){
    ezcDbInstance::$db=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $auto=$driver==='mysql'?'BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY':'INTEGER PRIMARY KEY AUTOINCREMENT';
    $engine=$driver==='mysql'?' ENGINE=InnoDB':'';
    $db->exec('CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY,status INTEGER NOT NULL,user_id INTEGER NOT NULL,support_informed INTEGER NOT NULL,chat_variables TEXT)'.$engine);
    $db->exec('CREATE TEMPORARY TABLE lh_msg(id '.$auto.',chat_id INTEGER NOT NULL,user_id INTEGER NOT NULL,msg TEXT NOT NULL)'.$engine);
    $db->exec('CREATE TEMPORARY TABLE lh_koshop_message_idempotency(id '.$auto.',chat_id INTEGER NOT NULL,action VARCHAR(16) NOT NULL,request_id VARCHAR(128) NOT NULL,payload_hash VARCHAR(64) NOT NULL,message_id INTEGER NOT NULL DEFAULT 0,response_json TEXT,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL,UNIQUE(chat_id,action,request_id))'.$engine);
    $fixture=function($fault)use($db){
        return new class($db,$fault){
            public int $id=7,$status=0,$user_id=0,$support_informed=0,$accept_time=0;
            public $user=false;
            public array $updated=[];public int $fallbacks=0;
            public function __construct(private PDO $db,public string $fault){}
            public function updateThis($params=[]){
                $this->updated=$params['update']??['status','user_id','support_informed'];
                if($this->fault==='throw')throw new RuntimeException('fixture update exception');
                if($this->fault==='false')return false;
                if($this->fault==='noop')return;
                $columns=$this->fault==='partial'?['status']:$this->updated;
                $sets=[];$values=[];
                foreach($columns as $column){$sets[]=$column.'=?';$values[]=$this->$column;}
                $values[]=$this->id;
                $this->db->prepare('UPDATE lh_chat SET '.implode(',',$sets).' WHERE id=?')->execute($values);
            }
            public function saveThis(){++$this->fallbacks;throw new RuntimeException('fixture broad save prohibited');}
        };
    };
    foreach(['throw'=>'text','false'=>'media','noop'=>'card','partial'=>'text'] as $fault=>$kind){
        $db->exec('DELETE FROM lh_msg');
        $db->exec('DELETE FROM lh_koshop_message_idempotency');
        $db->exec('DELETE FROM lh_chat');
        $db->exec("INSERT INTO lh_chat VALUES(7,0,0,0,'fixture metadata')");
        $chat=$fixture($fault);$created=0;
        $key='acceptance-'.$fault.'-fixture';$hash=koshopSellerReplyPayloadHash($kind,['fixture'=>'acceptance']);
        $callback=function()use($db,&$chat,&$created){
            koshopAutoAcceptChat($chat,'fixture seller',8);
            ++$created;
            $db->exec("INSERT INTO lh_msg(chat_id,user_id,msg) VALUES(7,8,'fixture')");
            return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId(),'content'=>'fixture']];
        };
        try{koshopExecuteIdempotentSellerReply(7,$kind,$key,$hash,$callback);throw new RuntimeException('Unconfirmed acceptance committed a message');}
        catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===503,'Unconfirmed acceptance must be retryable as unavailable');}
        idempotencyCheck($created===0&&$chat->fallbacks===0&&!$db->inTransaction(),'Failed acceptance cannot reach insertion or invoke a broad save');
        $row=$db->query('SELECT status,user_id,support_informed,chat_variables FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_NUM);
        idempotencyCheck(array_map('intval',array_slice($row,0,3))===[0,0,0]&&$row[3]==='fixture metadata','Failed acceptance rolls back native state');
        idempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===0&&(int)$db->query('SELECT COUNT(*) FROM lh_koshop_message_idempotency')->fetchColumn()===0,'Failed acceptance rolls back ledger and never inserts message');
        $chat=$fixture('');
        $sent=koshopExecuteIdempotentSellerReply(7,$kind,$key,$hash,$callback);
        idempotencyCheck($sent['ok']===true&&$created===1&&$chat->updated===['status','user_id','support_informed']&&!isset($chat->user)&&$chat->accept_time===0,'Retry updates only native columns and never writes virtual user or accept_time');
        $row=$db->query('SELECT status,user_id,support_informed,chat_variables FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_NUM);
        idempotencyCheck(array_map('intval',array_slice($row,0,3))===[1,8,1]&&$row[3]==='fixture metadata','Retry commits exact accepted state without disturbing metadata');
        $replay=koshopExecuteIdempotentSellerReply(7,$kind,$key,$hash,$callback);
        idempotencyCheck(!empty($replay['idempotentReplay'])&&$created===1,'Acceptance retry remains idempotent');
    }
    echo "PASS seller auto-accept storage failure rolls back text/media/card and exact retry ($driver).\n";
}
verifySellerAcceptanceStorage(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]));
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    verifySellerAcceptanceStorage(new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]));
}

function koshopInvalidateUnreadTotalCache($db){}
$projectionStart=strpos($source,'function koshopSaveChatVariables(');
$projectionEnd=strpos($source,'class KoshopIdempotencyException',$projectionStart);
eval(substr($source,$projectionStart,$projectionEnd-$projectionStart));
class SellerProjectionFaultDb extends PDO{
    public bool $failProjection=false;
    public function prepare(string $query,array $options=[]):PDOStatement|false{
        if($this->failProjection&&str_starts_with($query,'SELECT last_msg_id,last_op_msg_time,time,user_status,chat_variables FROM lh_chat'))
            throw new PDOException('fixture verification unavailable');
        return parent::prepare($query,$options);
    }
}
function verifySellerProjectionWrite(SellerProjectionFaultDb $db){
    ezcDbInstance::$db=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $auto=$driver==='mysql'?'BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY':'INTEGER PRIMARY KEY AUTOINCREMENT';
    $engine=$driver==='mysql'?' ENGINE=InnoDB':'';
    $db->exec('CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY,last_msg_id BIGINT,last_op_msg_time BIGINT,time BIGINT,user_status INTEGER,chat_variables TEXT)'.$engine);
    $db->exec('CREATE TEMPORARY TABLE lh_msg(id '.$auto.',chat_id INTEGER NOT NULL,user_id INTEGER NOT NULL,msg TEXT NOT NULL)'.$engine);
    $db->exec('CREATE TEMPORARY TABLE lh_koshop_message_idempotency(id '.$auto.',chat_id INTEGER NOT NULL,action VARCHAR(16) NOT NULL,request_id VARCHAR(128) NOT NULL,payload_hash VARCHAR(64) NOT NULL,message_id INTEGER NOT NULL DEFAULT 0,response_json TEXT,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL,UNIQUE(chat_id,action,request_id))'.$engine);
    $fixture=function($fault)use($db){
        return new class($db,$fault){
            public int $id=7,$last_msg_id=0,$last_op_msg_time=0,$time=0,$user_status=0;
            public string $chat_variables='{"keep":true}';
            public function __construct(private PDO $db,public string $fault){}
            public function updateThis($params=[]){
                $columns=$params['update'];
                if($this->fault==='activity-noop'&&in_array('last_msg_id',$columns,true))return;
                if($this->fault==='cursor-noop'&&in_array('chat_variables',$columns,true))return;
                if($this->fault==='partial-activity'&&in_array('last_msg_id',$columns,true))$columns=['time'];
                $sets=[];$values=[];
                foreach($columns as $column){$sets[]=$column.'=?';$values[]=$this->$column;}
                $values[]=$this->id;
                $this->db->prepare('UPDATE lh_chat SET '.implode(',',$sets).' WHERE id=?')->execute($values);
            }
        };
    };
    foreach(['activity-noop'=>'text','cursor-noop'=>'media','partial-activity'=>'card','verify-throw'=>'text'] as $fault=>$kind){
        $db->exec('DELETE FROM lh_msg');$db->exec('DELETE FROM lh_koshop_message_idempotency');$db->exec('DELETE FROM lh_chat');
        $db->prepare('INSERT INTO lh_chat VALUES(7,0,0,0,0,?)')->execute(['{"keep":true}']);
        $chat=$fixture($fault);$created=0;$db->failProjection=$fault==='verify-throw';
        $key='projection-'.$fault.'-fixture';$hash=koshopSellerReplyPayloadHash($kind,['fixture'=>'projection']);
        $callback=function()use($db,&$chat,&$created,$kind){
            $db->exec("INSERT INTO lh_msg(chat_id,user_id,msg) VALUES(7,8,'fixture')");
            $id=(int)$db->lastInsertId();++$created;
            koshopPersistSellerReply($chat,(object)['id'=>$id,'time'=>1000],$kind,true);
            return ['ok'=>true,'message'=>['id'=>$id,'content'=>'fixture']];
        };
        try{koshopExecuteIdempotentSellerReply(7,$kind,$key,$hash,$callback);throw new RuntimeException('Unconfirmed chat projection committed a message');}
        catch(KoshopIdempotencyException $e){idempotencyCheck($e->httpStatus===503,'Unconfirmed seller projection must remain unavailable');}
        idempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===0&&(int)$db->query('SELECT COUNT(*) FROM lh_koshop_message_idempotency')->fetchColumn()===0,'Unconfirmed projection rolls back message and ledger');
        $row=$db->query('SELECT last_msg_id,last_op_msg_time,time,user_status,chat_variables FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_NUM);
        idempotencyCheck(array_map('intval',array_slice($row,0,4))===[0,0,0,0]&&$row[4]==='{"keep":true}'&&!$db->inTransaction(),'Unconfirmed projection rolls back chat state');
        $chat=$fixture('');$db->failProjection=false;$sent=koshopExecuteIdempotentSellerReply(7,$kind,$key,$hash,$callback);
        $id=(int)$sent['message']['id'];$row=$db->query('SELECT last_msg_id,last_op_msg_time,time,user_status,chat_variables FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_NUM);
        $vars=json_decode($row[4],true);
        idempotencyCheck(array_map('intval',array_slice($row,0,4))===[$id,1000,1000,1]&&$vars['koshop_seller_read_message_id']===$id&&$vars['keep']===true,'Verified retry persists exact activity/cursor');
        $replay=koshopExecuteIdempotentSellerReply(7,$kind,$key,$hash,$callback);
        idempotencyCheck(!empty($replay['idempotentReplay'])&&$created===2&&(int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===1,'Same request is safely replayed after verified retry');
    }
    echo "PASS seller message projection silent/partial writes roll back and exact retry ($driver).\n";
}
verifySellerProjectionWrite(new SellerProjectionFaultDb('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]));
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    verifySellerProjectionWrite(new SellerProjectionFaultDb('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]));
}
