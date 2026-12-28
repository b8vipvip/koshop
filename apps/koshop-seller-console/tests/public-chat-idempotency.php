<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-idempotency.php';

function publicIdempotencyCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
function publicIdempotencyFixture(PDO $db, bool $caseInsensitive=false): void {
    $collation=$caseInsensitive?' COLLATE NOCASE':'';
    $db->exec("CREATE TABLE lh_msg (id INTEGER PRIMARY KEY,chat_id INTEGER NOT NULL,user_id INTEGER NOT NULL,msg TEXT NOT NULL)");
    $db->exec("CREATE TABLE lh_koshop_message_idempotency (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id INTEGER NOT NULL,
        action VARCHAR(16) NOT NULL,
        request_id VARCHAR(128)$collation NOT NULL,
        payload_hash CHAR(64) NOT NULL,
        message_id INTEGER NOT NULL DEFAULT 0,
        response_json TEXT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(chat_id, action, request_id)
    )");
}
$db = new PDO('sqlite::memory:', null, null, array(PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION));
publicIdempotencyFixture($db);
$payload = array('content' => 'same text');
$hash = koshopPublicIdempotencyPayloadHash('text', $payload);
$writes = 0;
$create = function () use (&$writes,$db) {
    $writes++;
    $db->exec("INSERT INTO lh_msg VALUES(101,7,0,'same text')");
    return array('ok' => true, 'message' => array('id' => 101, 'content' => 'same text'));
};
$first = koshopPublicIdempotencyExecute($db, 7, 'text', 'request-id-00000001', $hash, $create);
publicIdempotencyCheck($first['message']['id'] === 101 && $writes === 1, 'First request must create and persist exactly one message.');
// Simulate a committed write whose HTTP response was lost: retry must return the stored response.
$replay = koshopPublicIdempotencyExecute($db, 7, 'text', 'request-id-00000001', $hash, function () use (&$writes) {
    $writes++;
    return array('ok' => true, 'message' => array('id' => 999));
});
publicIdempotencyCheck(!empty($replay['idempotentReplay']) && $replay['message']['id'] === 101 && $writes === 1,
    'A retry after commit must return the original result without a second write.');
$status = koshopPublicIdempotencyStatus($db, 7, 'text', 'request-id-00000001');
publicIdempotencyCheck($status['status'] === 'committed' && $status['message']['id'] === 101,
    'Status lookup must reconcile a committed but unacknowledged request.');
publicIdempotencyCheck(koshopPublicIdempotencyStatus($db, 7, 'text', 'request-id-00000002')['status'] === 'not_found',
    'Status lookup must distinguish requests that never committed.');

$second = koshopPublicIdempotencyExecute($db, 7, 'text', 'request-id-00000002', $hash, function () use($db) {
    $db->exec("INSERT INTO lh_msg VALUES(102,7,0,'same text')");
    return array('ok' => true, 'message' => array('id' => 102, 'content' => 'same text'));
});
publicIdempotencyCheck($second['message']['id'] === 102, 'A different request ID must allow intentionally identical content.');
$card = koshopPublicIdempotencyExecute($db, 7, 'card', 'request-id-00000001', koshopPublicIdempotencyPayloadHash('card', array('sku' => 1)), function () use($db) {
    $db->exec("INSERT INTO lh_msg VALUES(103,7,0,'card fixture')");
    return array('ok' => true, 'message' => array('id' => 103));
});
publicIdempotencyCheck($card['message']['id'] === 103, 'Request IDs must be scoped by action kind.');

try {
    koshopPublicIdempotencyExecute($db, 7, 'text', 'request-id-00000001', koshopPublicIdempotencyPayloadHash('text', array('content' => 'different')), function () {
        return array('ok' => true, 'message' => array('id' => 104));
    });
    throw new RuntimeException('Reusing an ID for different content must return 409.');
} catch (KoshopPublicIdempotencyException $e) {
    publicIdempotencyCheck($e->httpStatus === 409, 'Payload mismatch must return HTTP 409.');
}

try {
    koshopPublicIdempotencyExecute($db, 7, 'text', 'request-id-00000003', $hash, function () {
        throw new RuntimeException('simulated process failure before commit');
    });
    throw new RuntimeException('The simulated write failure must propagate.');
} catch (RuntimeException $e) {
    publicIdempotencyCheck($e->getMessage() === 'simulated process failure before commit', 'Unexpected failure while testing rollback.');
}
publicIdempotencyCheck(koshopPublicIdempotencyStatus($db, 7, 'text', 'request-id-00000003')['status'] === 'not_found',
    'A rolled-back operation must not leave a durable processing record.');

$db->prepare('INSERT INTO lh_koshop_message_idempotency (chat_id, action, request_id, payload_hash, message_id, response_json, created_at, updated_at) VALUES (?, ?, ?, ?, 0, NULL, ?, ?)')->execute(array(7, 'public_media', 'request-id-00000004', $hash, time(), time()));
$mediaHash = koshopPublicIdempotencyPayloadHash('media', array('fileHash' => 'abc123'));
$db->beginTransaction();
$media = koshopPublicIdempotencyExecuteInTransaction($db, 7, 'media', 'request-id-00000005', $mediaHash, function () use($db) {
    $db->exec("INSERT INTO lh_msg VALUES(105,7,0,'media fixture')");
    return array('ok' => true, 'message' => array('id' => 105, 'type' => 'image'));
});
$db->commit();
publicIdempotencyCheck($media['message']['id'] === 105
    && koshopPublicIdempotencyStatus($db, 7, 'media', 'request-id-00000005')['status'] === 'committed',
    'Media idempotency must work inside the upload manifest transaction.');
$db->beginTransaction();
$mediaReplay = koshopPublicIdempotencyExecuteInTransaction($db, 7, 'media', 'request-id-00000005', $mediaHash, function () {
    throw new RuntimeException('A media replay must never write a second message.');
});
$db->rollBack();
publicIdempotencyCheck(!empty($mediaReplay['idempotentReplay']) && $mediaReplay['message']['id'] === 105,
    'Media retries inside an active upload transaction must return the original response.');
$missingDb = new PDO('sqlite::memory:', null, null, array(PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION));
try {
    koshopPublicIdempotencyExecute($missingDb, 7, 'text', 'request-id-00000006', $hash, $create);
    throw new RuntimeException('A missing idempotency table must fail closed.');
} catch (KoshopPublicIdempotencyException $e) {
    publicIdempotencyCheck($e->httpStatus === 503, 'Missing idempotency migration must return HTTP 503.');
}

publicIdempotencyCheck(koshopPublicIdempotencyStatus($db, 7, 'media', 'request-id-00000004')['status'] === 'processing',
    'Status lookup must report an existing in-flight record without guessing success.');

try {
    koshopPublicRequireIdempotencyKey('bad');
    throw new RuntimeException('Invalid request IDs must be rejected.');
} catch (KoshopPublicIdempotencyException $e) {
    publicIdempotencyCheck($e->httpStatus === 400, 'Invalid request ID must return HTTP 400.');
}

echo "PASS public message idempotency: replay, payload mismatch, same-content distinct IDs, rollback and status reconciliation.\\n";

$db->exec('CREATE TABLE lh_chat (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, chat_variables TEXT)');
$db->exec("INSERT INTO lh_chat VALUES (200,'new-hash','fresh')");
$stale = new class {
    public int $id=200;
    public string $hash='old-hash';
    public string $chat_variables='stale';
    public function setState(array $row): void { $this->hash=$row['hash']; $this->chat_variables=$row['chat_variables']; }
};
$authorizedWrites=0;
$authorizedCreate=function() use (&$authorizedWrites,$stale,$db) {
    $authorizedWrites++;
    publicIdempotencyCheck($stale->chat_variables==='fresh','Fresh database chat snapshot required before buyer message');
    $db->exec("INSERT INTO lh_msg VALUES(200,200,0,'current session')");
    return ['ok'=>true,'message'=>['id'=>200]];
};
$authorize=function(PDO $db) use($stale) { koshopPublicReplyAuthorizer($stale,'old-hash')($db); };
$key='buyer-rotated-session-0001';
try {
    koshopPublicIdempotencyExecute($db,200,'text',$key,$hash,$authorizedCreate,$authorize);
    throw new RuntimeException('Rotated buyer session must not send');
} catch(KoshopPublicIdempotencyException $e) {
    publicIdempotencyCheck($e->httpStatus===403,'Stale session must be rejected');
}
publicIdempotencyCheck($authorizedWrites===0 && koshopPublicIdempotencyStatus($db,200,'text',$key)['status']==='not_found','Denied reservation must roll back');
$db->exec("UPDATE lh_chat SET hash='old-hash' WHERE id=200");
$sent=koshopPublicIdempotencyExecute($db,200,'text',$key,$hash,$authorizedCreate,$authorize);
publicIdempotencyCheck($sent['ok'] && $authorizedWrites===1,'Authorized current session can send');
$db->exec("UPDATE lh_chat SET hash='new-hash' WHERE id=200");
try {
    koshopPublicIdempotencyExecute($db,200,'text',$key,$hash,$authorizedCreate,$authorize);
    throw new RuntimeException('Rotated buyer session must not replay cached result');
} catch(KoshopPublicIdempotencyException $e) {
    publicIdempotencyCheck($e->httpStatus===403,'Stale session must not receive cached response');
}
publicIdempotencyCheck($authorizedWrites===1,'No extra buyer message may be created');
echo "PASS public send refreshes locked chat and denies rotated session send/replay.\n";

foreach([$key,'buyer-rotated-session-missing'] as $lookup){
    try{
        koshopPublicIdempotencyStatus($db,200,'text',$lookup,'old-hash');
        throw new RuntimeException('Rotated session must not disclose status or cached message');
    }catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===403,'Revoked status lookup must be denied');}
}
try{
    koshopPublicIdempotencyStatus($db,200,'text',$key,'NEW-HASH');
    throw new RuntimeException('Session hash comparison must be case-sensitive');
}catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===403,'Case changed hash must be denied');}
$current=koshopPublicIdempotencyStatus($db,200,'text',$key,'new-hash');
publicIdempotencyCheck($current['status']==='committed' && $current['message']['id']===200,'Current session may reconcile its own committed message');
publicIdempotencyCheck(koshopPublicIdempotencyStatus($db,200,'text','buyer-rotated-session-missing','new-hash')['status']==='not_found','Current session receives not found normally');
echo "PASS current buyer session authorization for committed and missing status.\n";

$corruptWriterCalls=0;
$badResponses=[
    '{"ok":true,"message":{"id":999}}',
    '{"ok":"true","message":{"id":101}}',
    '{"ok":true,"message":{"id":"0101"}}',
    '{"ok":true,"message":{"id":true}}',
    '{"ok":true,"message":{"id":101.0}}',
    '{"ok":true,"message":{"id":"9999999999999999999999999999"}}',
];
$updateCached=$db->prepare("UPDATE lh_koshop_message_idempotency SET response_json=? WHERE chat_id=7 AND action='public_text' AND request_id='request-id-00000001'");
foreach($badResponses as $bad){
    $updateCached->execute([$bad]);
    foreach([
        fn()=>koshopPublicIdempotencyStatus($db,7,'text','request-id-00000001'),
        function()use($db,$hash,&$corruptWriterCalls){
            return koshopPublicIdempotencyExecute($db,7,'text','request-id-00000001',$hash,function()use(&$corruptWriterCalls){$corruptWriterCalls++;return ['ok'=>true,'message'=>['id'=>999]];});
        }
    ] as $lookup){
        try{$lookup();throw new RuntimeException('Invalid ledger was accepted');}
        catch(RuntimeException $e){publicIdempotencyCheck($e->getMessage()==='Stored public message idempotency response is invalid','Corrupt response must fail closed without replay');}
    }
    publicIdempotencyCheck($db->query("SELECT response_json FROM lh_koshop_message_idempotency WHERE chat_id=7 AND request_id='request-id-00000001' AND action='public_text'")->fetchColumn()===$bad,'Corrupt reservation remains untouched');
}
publicIdempotencyCheck($corruptWriterCalls===0,'Never run writer on corrupt replay');
$legacy=$first;$legacy['message']['id']='101';
$updateCached->execute([json_encode($legacy,JSON_THROW_ON_ERROR)]);
publicIdempotencyCheck(koshopPublicIdempotencyStatus($db,7,'text','request-id-00000001')['message']['id']==='101','Canonical legacy decimal string ID equals stored numeric ID');
$updateCached->execute([json_encode($first,JSON_THROW_ON_ERROR)]);
publicIdempotencyCheck(koshopPublicIdempotencyStatus($db,7,'text','request-id-00000001')['message']['id']===101,'Restored valid ledger response accepted');
try{
    koshopPublicIdempotencyExecute($db,7,'text','invalid-new-result-001',$hash,fn()=>['ok'=>1,'message'=>['id'=>101]]);
    throw new RuntimeException('Invalid newly created message accepted');
}catch(RuntimeException $e){publicIdempotencyCheck($e->getMessage()==='Public message creation did not return a persisted message','Nonboolean success must fail closed');}
publicIdempotencyCheck(koshopPublicIdempotencyStatus($db,7,'text','invalid-new-result-001')['status']==='not_found','Invalid newly created result must roll back reservation');
echo "PASS public cached response identity and strict success validation.\n";

$db->exec("INSERT INTO lh_msg VALUES(301,8,0,'other chat'),(302,7,12,'seller fixture')");
$badOwnership=$db->prepare("UPDATE lh_koshop_message_idempotency SET message_id=?,response_json=? WHERE chat_id=7 AND action='public_text' AND request_id='request-id-00000001'");
foreach([301,302,303] as $wrong){
 $bad=json_encode(['ok'=>true,'message'=>['id'=>$wrong,'content'=>'fixture']]);
 $badOwnership->execute([$wrong,$bad]);
 foreach([
  fn()=>koshopPublicIdempotencyStatus($db,7,'text','request-id-00000001'),
  fn()=>koshopPublicIdempotencyExecute($db,7,'text','request-id-00000001',$hash,$create)
 ] as $lookup){
  try{$lookup();throw new LogicException('Foreign seller or missing message was returned');}
  catch(RuntimeException $e){publicIdempotencyCheck($e->getMessage()==='Stored public message idempotency response is invalid','Wrong message row must fail closed');}
 }
 publicIdempotencyCheck($writes===1,'Damaged ledger must not execute writer again');
}
$badOwnership->execute([101,json_encode($first)]);
publicIdempotencyCheck(koshopPublicIdempotencyStatus($db,7,'text','request-id-00000001')['status']==='committed','Restored buyer message accepted');
$before=(int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn();
try{
 koshopPublicIdempotencyExecute($db,7,'text','buyer-wrong-message-0001',$hash,function()use($db){
  $db->exec("INSERT INTO lh_msg VALUES(304,8,0,'wrong chat')");
  return ['ok'=>true,'message'=>['id'=>304]];
 });
 throw new LogicException('Foreign buyer writer unexpectedly committed');
}catch(RuntimeException $e){publicIdempotencyCheck($e->getMessage()==='Public message creation did not return a persisted message','Invalid message must roll back');}
publicIdempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===$before,'Foreign message write rolls back');
echo "PASS buyer ledger actual conversation and buyer sender ownership, corrupt replay and rollback.\\n";


// Mutable catalog metadata is not the identity of an already-selected card.
require_once dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/identity.php';
$cardDb=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
publicIdempotencyFixture($cardDb);
$cardDb->exec('CREATE TABLE lh_chat (id INTEGER PRIMARY KEY,hash TEXT NOT NULL,chat_variables TEXT)');
$cardDb->prepare('INSERT INTO lh_chat VALUES (?,?,?)')->execute([7,'fixture-hash',json_encode(['koshop_user_id'=>'42','koshop_identity_verified'=>1])]);
$chat=new class {
    public int $id=7;
    public function setState(array $row): void {}
};
$product=['koshopType'=>'product_card','productId'=>'42','title'=>'Original','price'=>'1.00'];
$changed=['koshopType'=>'product_card','productId'=>'42','title'=>'Changed','price'=>'2.00'];
$productIntent=['type'=>'product_card','id'=>'42'];
$authorize=koshopPublicReplyAuthorizer($chat,'fixture-hash');
$writes=0;
$make=function($payload)use($cardDb,&$writes){
    return function()use($cardDb,&$writes,$payload){
        $writes++;
        $id=100+$writes;
        $cardDb->prepare('INSERT INTO lh_msg VALUES(?,7,0,?)')->execute([$id,json_encode($payload)]);
        return ['ok'=>true,'message'=>['id'=>$id,'sender'=>'buyer','type'=>$payload['koshopType'],'card'=>$payload]];
    };
};
$key='legacy-mutable-card-0001';
// Commit an old-format ledger without an explicit card-intent parameter.
$first=koshopPublicIdempotencyExecute($cardDb,7,'card',$key,koshopPublicIdempotencyPayloadHash('card',$product),$make($product),$authorize);
$retry=koshopPublicIdempotencyExecute($cardDb,7,'card',$key,koshopPublicIdempotencyPayloadHash('card',$changed),$make($changed),$authorize,$productIntent);
publicIdempotencyCheck(!empty($retry['idempotentReplay'])&&$retry['message']===$first['message']&&$writes===1,'Changed catalog data after lost response must return original committed card');
publicIdempotencyCheck(koshopPublicReplayCommittedCard($cardDb,7,$key,$productIntent,$authorize)['message']===$first['message'],'Committed retry needs no fresh catalog lookup');
publicIdempotencyCheck(koshopPublicReplayCommittedCard($cardDb,7,'missing-card-request-001',$productIntent,$authorize)===null,'Unknown intent must proceed to authoritative lookup');
foreach ([['type'=>'product_card','id'=>'43'],['type'=>'order_card','id'=>'42']] as $conflict) {
    foreach ([
        fn()=>koshopPublicReplayCommittedCard($cardDb,7,$key,$conflict,$authorize),
        fn()=>koshopPublicIdempotencyExecute($cardDb,7,'card',$key,koshopPublicIdempotencyPayloadHash('card',$changed),$make($changed),$authorize,$conflict)
    ] as $lookup) {
        try {$lookup();throw new RuntimeException('Conflicting selected item was replayed');}
        catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===409,'Different selected item/type must retain 409');}
    }
}
publicIdempotencyCheck($writes===1,'Card retries/conflicts cannot create another message');
$next=koshopPublicIdempotencyExecute($cardDb,7,'card','different-card-id-0001',koshopPublicIdempotencyPayloadHash('card',$changed),$make($changed),$authorize,$productIntent);
publicIdempotencyCheck($writes===2&&$next['message']['card']['title']==='Changed','Separate request may intentionally send changed/current metadata');

$order=['koshopType'=>'order_card','orderId'=>'7','orderNo'=>'fixture-order','statusText'=>'待发货','amount'=>'10.00'];
$orderIntent=['type'=>'order_card','id'=>'7'];$orderKey='order-replay-current-001';
$orderAuth=koshopPublicReplyAuthorizer($chat,'fixture-hash','42');
$sent=koshopPublicIdempotencyExecute($cardDb,7,'card',$orderKey,koshopPublicIdempotencyPayloadHash('card',$order),$make($order),$orderAuth,$orderIntent);
publicIdempotencyCheck(koshopPublicReplayCommittedCard($cardDb,7,$orderKey,$orderIntent,$orderAuth)['message']===$sent['message'],'Verified current order owner can replay original card');
$cardDb->prepare('UPDATE lh_chat SET chat_variables=? WHERE id=7')->execute([json_encode(['koshop_user_id'=>'43','koshop_identity_verified'=>1])]);
try{koshopPublicReplayCommittedCard($cardDb,7,$orderKey,$orderIntent,$orderAuth);throw new RuntimeException('Stale order owner received replay');}
catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===403,'Order replay requires the current locked buyer identity');}
$cardDb->exec("UPDATE lh_chat SET hash='rotated' WHERE id=7");
try{koshopPublicReplayCommittedCard($cardDb,7,$key,$productIntent,$authorize);throw new RuntimeException('Rotated session received replay');}
catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===403,'Card replay requires the current locked session');}
publicIdempotencyCheck($writes===3&&(int)$cardDb->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===3,'Only original and intentional separate cards exist');
echo "PASS card intent replay across mutable metadata, legacy ledger, exact selection and current buyer authorization.\n";

foreach ([1234567890123456,true,[],null,' request-id-00000001',"request-id-00000001\n"] as $invalid) {
    try{koshopPublicRequireIdempotencyKey($invalid);throw new RuntimeException('A malformed request ID was normalized');}
    catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===400,'Malformed ID returns 400');}
}
// Model the old native MySQL unicode_ci ASCII matching with SQLite NOCASE.
// A case variant is not the same attempt, even with identical payload.
$caseDb=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
publicIdempotencyFixture($caseDb,true);
$caseDb->exec("CREATE TABLE lh_chat(id INTEGER PRIMARY KEY,hash TEXT NOT NULL,chat_variables TEXT)");
$caseDb->exec("INSERT INTO lh_chat VALUES (7,'fixture-hash','{}')");
$caseWrites=0;
$caseCreate=function()use($caseDb,&$caseWrites){
    $caseWrites++;
    $caseDb->exec("INSERT INTO lh_msg VALUES(900,7,0,'case fixture')");
    return ['ok'=>true,'message'=>['id'=>900,'content'=>'case fixture']];
};
$key='Case-sensitive-request-01';$alias=strtolower($key);
koshopPublicIdempotencyExecute($caseDb,7,'text',$key,$hash,$caseCreate);
foreach([null,'fixture-hash'] as $sessionHash){
    try{koshopPublicIdempotencyStatus($caseDb,7,'text',$alias,$sessionHash);throw new RuntimeException('Another key was reported committed');}
    catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===409,'A case-insensitive key collision must fail closed');}
}
try{koshopPublicIdempotencyStatus($caseDb,7,'text',$alias,'wrong-hash');throw new RuntimeException('Wrong session learned request state');}
catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===403,'Hash authorization precedes collision disclosure');}
try{koshopPublicIdempotencyExecute($caseDb,7,'text',$alias,$hash,$caseCreate);throw new RuntimeException('Case alias replayed another result');}
catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===409,'Case alias cannot acknowledge or dispatch');}
publicIdempotencyCheck($caseWrites===1&&koshopPublicIdempotencyStatus($caseDb,7,'text',$key,'fixture-hash')['status']==='committed','Exact original request remains committed and replayable');
$replay=koshopPublicIdempotencyExecute($caseDb,7,'text',$key,$hash,$caseCreate);
publicIdempotencyCheck(!empty($replay['idempotentReplay'])&&$caseWrites===1,'Exact replay remains idempotent');
// On a case-sensitive schema both distinct IDs may intentionally send identical content.
$binaryDb=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
publicIdempotencyFixture($binaryDb);
$binaryCreate=function()use($binaryDb){$id=(int)$binaryDb->query('SELECT COALESCE(MAX(id),900)+1 FROM lh_msg')->fetchColumn();$binaryDb->exec("INSERT INTO lh_msg VALUES($id,7,0,'case fixture')");return ['ok'=>true,'message'=>['id'=>$id,'content'=>'case fixture']];};
$firstCase=koshopPublicIdempotencyExecute($binaryDb,7,'text',$key,$hash,$binaryCreate);
$secondCase=koshopPublicIdempotencyExecute($binaryDb,7,'text',$alias,$hash,$binaryCreate);
publicIdempotencyCheck($firstCase['message']['id']!==$secondCase['message']['id'],'Case-sensitive schema distinguishes intentionally different keys');
echo "PASS exact buyer request ID and legacy collation collision protection.\n";

$cardKey='Case-sensitive-card-01';$cardAlias=strtolower($cardKey);
$caseCard=['koshopType'=>'product_card','productId'=>'42','title'=>'case fixture','price'=>'1.00'];
$caseIntent=['type'=>'product_card','id'=>'42'];
$caseAuth=koshopPublicReplyAuthorizer($chat,'fixture-hash');
$caseCardResponse=koshopPublicIdempotencyExecute($caseDb,7,'card',$cardKey,koshopPublicIdempotencyPayloadHash('card',$caseCard),function()use($caseDb,$caseCard){
    $caseDb->prepare('INSERT INTO lh_msg VALUES(901,7,0,?)')->execute([json_encode($caseCard)]);
    return ['ok'=>true,'message'=>['id'=>901,'sender'=>'buyer','type'=>'product_card','card'=>$caseCard]];
},$caseAuth,$caseIntent);
try{koshopPublicReplayCommittedCard($caseDb,7,$cardAlias,$caseIntent,$caseAuth);throw new RuntimeException('Case alias preflight returned another card');}
catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===409,'Card preflight rejects nonmatching case token before returning stored card');}
publicIdempotencyCheck(koshopPublicReplayCommittedCard($caseDb,7,$cardKey,$caseIntent,$caseAuth)['message']===$caseCardResponse['message'],'Exact committed card preflight remains valid');
$caseDb->exec("UPDATE lh_chat SET hash='rotated' WHERE id=7");
try{koshopPublicReplayCommittedCard($caseDb,7,$cardAlias,$caseIntent,$caseAuth);throw new RuntimeException('Rotated session learned token collision');}
catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===403,'Card preflight authorization precedes token comparison');}
echo "PASS exact buyer card preflight token and current session protection.\n";
foreach ([true,null,0,-1,1.0,' 42','042','+42','1e2','sku-42',"42\n",'18446744073709551616'] as $invalid)
    publicIdempotencyCheck(koshopPublicCardIntent(['koshopType'=>'product_card','productId'=>$invalid])===null,'Malformed native product ID cannot normalize to selected intent');
foreach ([true,null,0,-1,1.0,' 42','../orders/42',"KS-42\n",str_repeat('A',81)] as $invalid)
    publicIdempotencyCheck(koshopPublicCardIntent(['koshopType'=>'order_card','orderId'=>$invalid])===null,'Malformed opaque order number cannot normalize to selected intent');
publicIdempotencyCheck(koshopPublicCardIntent(['koshopType'=>'product_card','productId'=>'18446744073709551615'])===['type'=>'product_card','id'=>'18446744073709551615'],'Exact native uint64 product intent remains valid');
publicIdempotencyCheck(koshopPublicCardIntent(['koshopType'=>'order_card','orderId'=>'KS-20261228-0001'])===['type'=>'order_card','id'=>'KS-20261228-0001'],'Opaque buyer order number remains valid card intent');
echo "PASS strict native card intent.\n";


class BuyerTxnFaultPDO extends PDO {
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
    $tx=new BuyerTxnFaultPDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    publicIdempotencyFixture($tx);
    $writes=0;$key='buyer-transaction-fixture-123';$hash=koshopPublicIdempotencyPayloadHash('text',['content'=>'fixture']);
    $create=function()use($tx,&$writes,$fault){
        $writes++;
        $tx->exec("INSERT INTO lh_msg VALUES(101,7,0,'fixture')");
        if(str_starts_with($fault,'rollback')&&$tx->fault!=='')throw new RuntimeException('original buyer persistence error');
        return ['ok'=>true,'message'=>['id'=>101,'content'=>'fixture']];
    };
    $tx->fault=$fault;
    try{koshopPublicIdempotencyExecute($tx,7,'text',$key,$hash,$create);throw new RuntimeException('False transaction result accepted as success');}
    catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===503&&!str_starts_with($fault,'rollback'),'Unconfirmed buyer transaction must be retryable error');}
    catch(RuntimeException $e){publicIdempotencyCheck(str_starts_with($fault,'rollback')&&$e->getMessage()==='original buyer persistence error','Rollback failure preserves original error');}
    if(str_starts_with($fault,'rollback')){
        publicIdempotencyCheck($tx->inTransaction(),'Unconfirmed rollback remains observable');
        $tx->fixtureRollback();
    }else publicIdempotencyCheck(!$tx->inTransaction(),'No transaction remains after failed begin/commit');
    $expected=$fault==='committed-false'?1:0;
    publicIdempotencyCheck((int)$tx->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===$expected,'Only a real commit persists buyer message');
    publicIdempotencyCheck((int)$tx->query('SELECT COUNT(*) FROM lh_koshop_message_idempotency')->fetchColumn()===$expected,'Ledger tracks actual commit result');
    if($fault==='begin-false')publicIdempotencyCheck($writes===0,'Failed begin does not invoke buyer mutation');
    $tx->fault='';
    $retry=koshopPublicIdempotencyExecute($tx,7,'text',$key,$hash,$create);
    publicIdempotencyCheck((int)$tx->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===1,'Exact buyer retry leaves one durable message');
    if($fault==='committed-false')publicIdempotencyCheck(!empty($retry['idempotentReplay'])&&$writes===1,'Ambiguous buyer commit replays existing message');
}
echo "PASS buyer false begin/commit, ambiguous commit replay, rollback failure and exact retry.\n";

$preflightDb=new BuyerTxnFaultPDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
publicIdempotencyFixture($preflightDb);
$preflightCard=['koshopType'=>'product_card','productId'=>'42','title'=>'fixture','price'=>'1.00'];
$preflightIntent=['type'=>'product_card','id'=>'42'];$preflightAuth=static function(PDO $db){};
$preflightKey='buyer-card-txn-fixture-123';
koshopPublicIdempotencyExecute($preflightDb,7,'card',$preflightKey,koshopPublicIdempotencyPayloadHash('card',$preflightCard),function()use($preflightDb,$preflightCard){
    $preflightDb->prepare('INSERT INTO lh_msg VALUES(901,7,0,?)')->execute([json_encode($preflightCard)]);
    return ['ok'=>true,'message'=>['id'=>901,'sender'=>'buyer','type'=>'product_card','card'=>$preflightCard]];
},$preflightAuth,$preflightIntent);
foreach(['begin-false','commit-false','committed-false'] as $fault){
    foreach([$preflightKey,'buyer-card-missing-fixture-123'] as $key){
        $preflightDb->fault=$fault;
        try{koshopPublicReplayCommittedCard($preflightDb,7,$key,$preflightIntent,$preflightAuth);throw new RuntimeException('Unconfirmed card preflight returned success or miss');}
        catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===503,'Preflight must not report hit/miss from an unconfirmed transaction');}
        publicIdempotencyCheck(!$preflightDb->inTransaction(),'Failed read commit cannot leave an open preflight transaction');
    }
}
$preflightDb->fault='rollback-throw';
try{koshopPublicReplayCommittedCard($preflightDb,7,$preflightKey,$preflightIntent,static function(PDO $db){throw new RuntimeException('primary card authorization failure');});throw new RuntimeException('Unconfirmed preflight rollback accepted');}
catch(RuntimeException $e){publicIdempotencyCheck($e->getMessage()==='primary card authorization failure','Preserve card authorization error when rollback fails');}
publicIdempotencyCheck($preflightDb->inTransaction(),'Failed rollback remains observable');$preflightDb->fixtureRollback();$preflightDb->fault='';
publicIdempotencyCheck(koshopPublicReplayCommittedCard($preflightDb,7,$preflightKey,$preflightIntent,$preflightAuth)['message']['id']===901,'Exact preflight recovers after error');
publicIdempotencyCheck(koshopPublicReplayCommittedCard($preflightDb,7,'buyer-card-missing-fixture-123',$preflightIntent,$preflightAuth)===null,'Confirmed missing preflight remains null');
echo "PASS buyer card preflight verified transaction hit/miss and primary error.\n";

class BuyerStatusFaultDb extends PDO {
    public string $fault='';
    public function __construct(){
        parent::__construct('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[BuyerStatusFaultStatement::class,[$this]]);
    }
    public function prepare(string $query,array $options=[]):PDOStatement|false{
        if($this->fault==='prepare-false'&&str_starts_with($query,'SELECT')&&strpos($query,'lh_koshop_message_idempotency')!==false)return false;
        return parent::prepare($query,$options);
    }
}
class BuyerStatusFaultStatement extends PDOStatement{
    protected function __construct(private BuyerStatusFaultDb $db){}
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

$statusDb=new BuyerStatusFaultDb();publicIdempotencyFixture($statusDb);
$statusDb->exec('CREATE TABLE lh_chat(id INTEGER PRIMARY KEY,hash TEXT NOT NULL)');
$statusDb->exec("INSERT INTO lh_chat VALUES(7,'fixture-current-hash')");
$statusKey='buyer-status-missing-fixture';
foreach(['execute-false','fetch-error','prepare-false'] as $fault){
    $statusDb->fault=$fault;
    foreach([null,'fixture-current-hash'] as $session){
        try{koshopPublicIdempotencyStatus($statusDb,7,'text',$statusKey,$session);throw new RuntimeException('Unverified buyer status returned as missing');}
        catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===503,'Failed status query remains unavailable, not missing or unauthorized');}
    }
    try{koshopPublicReplayCommittedCard($statusDb,7,$statusKey,['type'=>'product_card','id'=>'42'],static function(PDO $db){});throw new RuntimeException('Unverified card lookup reported missing');}
    catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===503&&!$statusDb->inTransaction(),'Failed card lookup cannot allow a false miss or leave open transaction');}
}
$statusDb->fault='';
publicIdempotencyCheck(koshopPublicIdempotencyStatus($statusDb,7,'text',$statusKey,'fixture-current-hash')['status']==='not_found','Verified missing buyer status remains distinct');
echo "PASS buyer status and card preflight prepare/execute/fetch failure unavailable.\n";

class BuyerAuthorizationFaultDb extends PDO{
    public string $fault='';
    public function __construct($dsn='sqlite::memory:',$username=null,$password=null){
        parent::__construct($dsn,$username,$password,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[BuyerAuthorizationFaultStatement::class,[$this]]);
    }
    public function prepare(string $query,array $options=[]):PDOStatement|false{
        if($this->fault==='prepare-false'&&str_starts_with($query,'SELECT * FROM lh_chat WHERE id'))return false;
        return parent::prepare($query,$options);
    }
}
class BuyerAuthorizationFaultStatement extends PDOStatement{
    protected function __construct(private BuyerAuthorizationFaultDb $db){}
    private function authQuery():bool{return str_starts_with($this->queryString,'SELECT * FROM lh_chat WHERE id');}
    public function execute(?array $params=null):bool{
        if($this->db->fault==='execute-false'&&$this->authQuery())return false;
        return parent::execute($params);
    }
    public function fetch(int $mode=PDO::FETCH_DEFAULT,int $cursorOrientation=PDO::FETCH_ORI_NEXT,int $cursorOffset=0):mixed{
        if($this->db->fault==='fetch-error'&&$this->authQuery())return false;
        return parent::fetch($mode,$cursorOrientation,$cursorOffset);
    }
    
    public function errorCode():?string{
        if(($this->db->fault==='fetch-error'&&$this->authQuery()))return 'HY000';
        return parent::errorCode();
    }
}

function verifyBuyerAuthorizationFault(BuyerAuthorizationFaultDb $authDb){
$driver=$authDb->getAttribute(PDO::ATTR_DRIVER_NAME);
$authDb->exec('CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY, hash VARCHAR(40), chat_variables TEXT)'.($driver==='mysql'?' ENGINE=InnoDB':''));
$authDb->exec("INSERT INTO lh_chat VALUES(7,'fixture-current-auth','{}')");
foreach(['execute-false','fetch-error','prepare-false'] as $fault){
    $chat=new class{public int $id=7;public bool $refreshed=false;public function setState(array $row){$this->refreshed=true;}};
    $authDb->fault=$fault;$authDb->beginTransaction();
    try{koshopPublicReplyAuthorizer($chat,'fixture-current-auth')($authDb);throw new RuntimeException('Unverified buyer authorization granted');}
    catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===503&&!$chat->refreshed,'Storage failure must not be misreported as invalid buyer hash or permit send');}
    finally{$authDb->rollBack();}
}
$authDb->fault='';$authDb->beginTransaction();
try{koshopPublicReplyAuthorizer($chat,'fixture-current-auth')($authDb);publicIdempotencyCheck($chat->refreshed,'Current authorized retry succeeds');}
finally{$authDb->rollBack();}
echo 'PASS buyer authorization storage failure remains unavailable rather than invalid session ('.$driver.").\n";
}
verifyBuyerAuthorizationFault(new BuyerAuthorizationFaultDb());
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1')verifyBuyerAuthorizationFault(new BuyerAuthorizationFaultDb('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root'));

class ezcDbInstance{
    public static PDO $db;
    public static function get():PDO{return self::$db;}
}
class erLhcoreClassModelmsg{
    public int $id=0,$chat_id=0,$user_id=0,$time=0;
    public string $msg='';
    public function saveThis(){
        $db=ezcDbInstance::get();
        $db->prepare('INSERT INTO lh_msg(chat_id,user_id,msg) VALUES(?,?,?)')->execute([$this->chat_id,$this->user_id,$this->msg]);
        $this->id=(int)$db->lastInsertId();
    }
}
$publicSource=file_get_contents(dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php');
$cardStart=strpos($publicSource,'function savePublicCard(');
$cardEnd=strpos($publicSource,'function koshopPublicAction(',$cardStart);
eval(substr($publicSource,$cardStart,$cardEnd-$cardStart));
function verifyBuyerMessageProjection(PDO $db){
    ezcDbInstance::$db=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $auto=$driver==='mysql'?'BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY':'INTEGER PRIMARY KEY AUTOINCREMENT';
    $engine=$driver==='mysql'?' ENGINE=InnoDB':'';
    $db->exec('CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY,hash VARCHAR(40),chat_variables TEXT,last_msg_id BIGINT,time BIGINT,user_status INTEGER,status INTEGER,has_unread_messages INTEGER,has_unread_op_messages INTEGER,last_user_msg_time BIGINT,pnd_time BIGINT)'.$engine);
    $db->exec('CREATE TEMPORARY TABLE lh_msg(id '.$auto.',chat_id INTEGER NOT NULL,user_id INTEGER NOT NULL,msg TEXT NOT NULL)'.$engine);
    $db->exec('CREATE TEMPORARY TABLE lh_koshop_message_idempotency(id '.$auto.',chat_id INTEGER NOT NULL,action VARCHAR(16) NOT NULL,request_id VARCHAR(128) NOT NULL,payload_hash VARCHAR(64) NOT NULL,message_id INTEGER NOT NULL DEFAULT 0,response_json TEXT,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL,UNIQUE(chat_id,action,request_id))'.$engine);
    $fixture=function($fault)use($db){
        return new class($db,$fault){
            public int $id=7,$last_msg_id=0,$time=1,$user_status=1,$status=2,$has_unread_messages=0,$has_unread_op_messages=0,$last_user_msg_time=0,$pnd_time=0;
            public function __construct(private PDO $db,private string $fault){}
            public function updateThis($params=[]){
                $columns=$params['update'];
                if($this->fault==='noop')return;
                if($this->fault==='partial')$columns=['time'];
                $sets=[];$values=[];
                foreach($columns as $column){$sets[]=$column.'=?';$values[]=$this->$column;}
                $values[]=$this->id;
                $this->db->prepare('UPDATE lh_chat SET '.implode(',',$sets).' WHERE id=?')->execute($values);
            }
        };
    };
    $reset=function()use($db){
        $db->exec('DELETE FROM lh_msg');$db->exec('DELETE FROM lh_koshop_message_idempotency');$db->exec('DELETE FROM lh_chat');
        $db->exec("INSERT INTO lh_chat VALUES(7,'fixture','{}',0,1,1,2,0,0,0,0)");
    };
    $stored=fn()=> $db->query('SELECT last_msg_id,time,user_status,status,has_unread_messages,has_unread_op_messages,last_user_msg_time,pnd_time FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_NUM);
    // Exercise the actual card creation path: before this fix a sole card
    // from a closed chat left it closed, unlike an ordinary text send.
    $reset();$chat=$fixture('');$payload=['koshopType'=>'product_card','productId'=>'42'];
    $hash=koshopPublicIdempotencyPayloadHash('card',$payload);
    $sent=koshopPublicIdempotencyExecute($db,7,'card','closed-buyer-card-fixture',$hash,function()use($chat,$payload){
        $m=savePublicCard($chat,7,$payload);return ['ok'=>true,'message'=>['id'=>$m->id]];
    });
    $row=array_map('intval',$stored());
    publicIdempotencyCheck($row[0]===(int)$sent['message']['id']&&$row[1]>1&&array_slice($row,2,4)===[0,1,1,1]&&$row[6]===$row[1]&&$row[7]===$row[1],'Buyer card-only send must reopen and advance exactly the same native state as text');
    foreach(['text','card','media'] as $kind){
        foreach(['noop','partial'] as $fault){
            $reset();$chat=$fixture($fault);$created=0;
            $key='buyer-projection-'.$kind.'-'.$fault.'-fixture';
            $hash=koshopPublicIdempotencyPayloadHash($kind,['kind'=>$kind]);
            $callback=function()use($db,$kind,&$chat,&$created,$payload){
                ++$created;
                if($kind==='card'){$m=savePublicCard($chat,7,$payload);}
                else {
                    $m=new erLhcoreClassModelmsg();$m->chat_id=7;$m->time=1000;$m->msg='fixture';$m->saveThis();
                    koshopPublicPersistBuyerMessageState($db,$chat,$m->id,$m->time);
                }
                return ['ok'=>true,'message'=>['id'=>$m->id]];
            };
            try{koshopPublicIdempotencyExecute($db,7,$kind,$key,$hash,$callback);throw new RuntimeException('Unverified buyer projection committed');}
            catch(KoshopPublicIdempotencyException $e){publicIdempotencyCheck($e->httpStatus===503,'Unverified buyer projection must return unavailable');}
            publicIdempotencyCheck(array_map('intval',$stored())===[0,1,1,2,0,0,0,0]&&!$db->inTransaction(),'Unconfirmed buyer projection rolls back native chat state');
            publicIdempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===0&&(int)$db->query('SELECT COUNT(*) FROM lh_koshop_message_idempotency')->fetchColumn()===0,'Unconfirmed buyer projection rolls back message and ledger');
            $chat=$fixture('');$retry=koshopPublicIdempotencyExecute($db,7,$kind,$key,$hash,$callback);
            $row=array_map('intval',$stored());
            publicIdempotencyCheck($row[0]===(int)$retry['message']['id']&&array_slice($row,2,4)===[0,1,1,1]&&$row[6]===$row[1]&&$row[7]===$row[1],'Verified retry persists native buyer chat state');
            $replay=koshopPublicIdempotencyExecute($db,7,$kind,$key,$hash,$callback);
            publicIdempotencyCheck(!empty($replay['idempotentReplay'])&&$created===2&&(int)$db->query('SELECT COUNT(*) FROM lh_msg')->fetchColumn()===1,'Buyer same ID is safe after projection retry');
        }
    }
    echo "PASS buyer text/card/media native projection parity and failed writes roll back ($driver).\n";
}
verifyBuyerMessageProjection(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]));
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    verifyBuyerMessageProjection(new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]));
}

class BuyerStartFixtureResult extends RuntimeException{
    public function __construct(public int $status,public array $payload){parent::__construct('captured start response');}
}
function pout($payload,$status=200){throw new BuyerStartFixtureResult($status,$payload);}
class BuyerSessionFaultDb extends PDO{
    public string $fault='';
    public function beginTransaction():bool{if($this->fault==='begin-false')return false;return parent::beginTransaction();}
    public function commit():bool{if($this->fault==='commit-false')return false;if($this->fault==='committed-false'){parent::commit();return false;}return parent::commit();}
}
$startTail=strpos($publicSource,'$response=koshopPublicCreateSession(');
if($startTail===false)$startTail=strpos($publicSource,'pout(koshopPublicCreateSession(');
if($startTail===false)$startTail=strpos($publicSource,'$c->identifier=\'koshop:\'.base64_encode');
$startTailEnd=strpos($publicSource,'}', $startTail);
publicIdempotencyCheck($startTail!==false&&$startTailEnd>$startTail,'Actual startup persistence/response tail exists');
$startTailCode=substr($publicSource,$startTail,$startTailEnd-$startTail);
function runBuyerStartPersistence($tail,$chat,$identity){
    $c=$chat;
    $verifiedUserId=$identity['koshop_user_id']??'';
    try{eval($tail);}
    catch(BuyerStartFixtureResult $r){return ['status'=>$r->status,'payload'=>$r->payload];}
    catch(KoshopPublicIdempotencyException $e){return ['status'=>$e->httpStatus,'payload'=>['ok'=>false]];}
    throw new RuntimeException('Expected buyer startup result');
}
function verifyBuyerStartPersistence(BuyerSessionFaultDb $db,string $tail){
    ezcDbInstance::$db=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $auto=$driver==='mysql'?'BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY':'INTEGER PRIMARY KEY AUTOINCREMENT';
    $engine=$driver==='mysql'?' ENGINE=InnoDB':'';
    $db->exec('CREATE TEMPORARY TABLE lh_chat(id '.$auto.',hash VARCHAR(40),chat_variables TEXT,nick VARCHAR(100),status INTEGER,user_id INTEGER,dep_id INTEGER,user_status INTEGER,time BIGINT)'.$engine);
    $oldHash=str_repeat('a',40);
    $db->prepare("INSERT INTO lh_chat(hash,chat_variables,nick,status,user_id,dep_id,user_status,time) VALUES(?,'{}','other',1,1,1,1,1000)")->execute([$oldHash]);
    $oldId=(int)$db->lastInsertId();
    $fixture=function($fault)use($db,$oldId){
        return new class($db,$fault,$oldId){
            public int $id=0,$status=1,$user_id=1,$dep_id=1,$user_status=1,$time=2000;
            public string $hash,$chat_variables='',$identifier='',$nick='fixture buyer';
            public function __construct(private PDO $db,private string $fault,private int $oldId){$this->hash=str_repeat('b',40);}
            public function saveThis(){
                if($this->fault==='throw')throw new RuntimeException('synthetic storage failure');
                if($this->fault==='false')return false;
                if($this->fault==='noop')return;
                if($this->fault==='stale-id'){$this->id=$this->oldId;return;}
                $hash=$this->fault==='wrong-hash'?str_repeat('c',40):$this->hash;
                $vars=$this->fault==='partial-identity'?'{}':$this->chat_variables;
                $this->db->prepare('INSERT INTO lh_chat(hash,chat_variables,nick,status,user_id,dep_id,user_status,time) VALUES(?,?,?,?,?,?,?,?)')->execute([$hash,$vars,$this->nick,$this->status,$this->user_id,$this->dep_id,$this->user_status,$this->time]);
                $this->id=(int)$this->db->lastInsertId();
            }
        };
    };
    $identity=['koshop_buyer_name'=>'fixture buyer','koshop_user_id'=>'123','koshop_identity_verified'=>1];
    foreach(['noop','false','throw','stale-id','wrong-hash','partial-identity','begin-false','commit-false'] as $fault){
        $db->fault=$fault;
        $chat=$fixture($fault);
        $reply=runBuyerStartPersistence($tail,$chat,$identity);
        $db->fault='';
        publicIdempotencyCheck($reply['status']===503&&empty($reply['payload']['session']),'Unverified startup must never expose a session: '.$fault);
        publicIdempotencyCheck((int)$db->query('SELECT COUNT(*) FROM lh_chat')->fetchColumn()===1&&!$db->inTransaction(),'Failed startup must retain only pre-existing chat: '.$fault);
    }
    $db->fault='committed-false';$chat=$fixture('');
    $ambiguous=runBuyerStartPersistence($tail,$chat,$identity);$db->fault='';
    publicIdempotencyCheck($ambiguous['status']===503&&empty($ambiguous['payload']['session'])&&!$db->inTransaction()
        &&(int)$db->query('SELECT COUNT(*) FROM lh_chat')->fetchColumn()===2,'Ambiguous actual commit must not expose a claimed session');
    // Discard only the disposable fixture row before testing a normal start.
    $db->prepare('DELETE FROM lh_chat WHERE id<>?')->execute([$oldId]);
    $chat=$fixture('');
    $reply=runBuyerStartPersistence($tail,$chat,$identity);
    $id=$reply['payload']['session']['id']??0;
    $session=$reply['payload']['session']['hash']??null;
    publicIdempotencyCheck($reply['status']===200&&$id>0&&$id!==$oldId&&$session===$chat->hash,'Only the exact new committed session succeeds');
    publicIdempotencyCheck(($reply['payload']['verifiedBuyerId']??null)===$identity['koshop_user_id'],'Verified account receipt must match the exact committed session');
    $row=$db->query('SELECT hash,chat_variables FROM lh_chat WHERE id='.(int)$id)->fetch(PDO::FETCH_ASSOC);
    publicIdempotencyCheck($row['hash']===$session&&json_decode($row['chat_variables'],true)===$identity&&!$db->inTransaction(),'Session response matches persisted identity and committed row');
    echo "PASS buyer startup verifies exact persisted session and transaction ($driver).\n";
}
verifyBuyerStartPersistence(new BuyerSessionFaultDb('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]),$startTailCode);
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    verifyBuyerStartPersistence(new BuyerSessionFaultDb('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]),$startTailCode);
}
