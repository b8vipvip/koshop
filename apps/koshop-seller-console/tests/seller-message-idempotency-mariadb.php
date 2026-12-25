<?php
declare(strict_types=1);
class ezcDbInstance {
    public static PDO $db;
    public static function get(): PDO { return self::$db; }
}
[$script, $folder, $mode, $id, $case] = $argv;
$root = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web';
$source = file_get_contents($root . '/modules/lhkoshopchat/api.php');
$start = strpos($source, 'class KoshopIdempotencyException');
$end = strpos($source, 'function koshopUnreadCounts(', $start);
if ($start === false || $end <= $start) throw new RuntimeException('Fixture could not find helpers');
eval(substr($source, $start, $end - $start));
// Verify migration and fresh-install definitions stay identical. Execute the
// migration's SQL verbatim; do not maintain a second MariaDB schema here.
function sellerIdempotencySchema(string $root): string {
    $ddls = [];
    foreach (['cli/lib/install.php', 'lib/core/lhcore/lhupdate.php'] as $file) {
        $contents = file_get_contents($root . '/' . $file);
        $count = preg_match_all('/CREATE TABLE IF NOT EXISTS `lh_koshop_message_idempotency`[^"]+?;/', $contents, $matches);
        if ($count !== 1) throw new RuntimeException('Expected a single ledger schema in ' . $file);
        $ddls[] = str_replace('\n', "\n", $matches[0][0]);
    }
    if ($ddls[0] !== $ddls[1]) throw new RuntimeException('Install and upgrade ledger schemas differ');
    return $ddls[1];
}

// Deterministic operator permission fixture; production policy is exercised separately.
function koshopOperatorCanReadChat($chat,$operatorId) { return (int)$chat->user_id===(int)$operatorId || (int)$chat->user_id===0; }
function koshopOperatorCanWriteChat($chat,$operatorId) { return koshopOperatorCanReadChat($chat,$operatorId) && (int)$chat->status!==2; }

if ($mode === 'schema') {
    echo sellerIdempotencySchema($root), PHP_EOL;
    exit;
}

// No external address, credential, or database override. Never drop or reset an
// existing schema; this worker only writes to a fresh per-run service database.
$db = new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_send_ci;charset=utf8mb4',
    'send_fixture', 'send_fixture_password', [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_EMULATE_PREPARES => false
    ]);
if ($db->query('SELECT DATABASE()')->fetchColumn() !== 'koshop_send_ci') throw new RuntimeException('Wrong fixture database');
$db->exec('SET SESSION innodb_lock_wait_timeout = 8');
ezcDbInstance::$db = $db;

if ($mode === 'retention') {
    require_once $root . '/modules/lhkoshopchat/public-idempotency.php';
    // Aged committed synthetic identities must survive unrelated sends.
    $calls = ['seller'=>0,'buyer'=>0];
    $chatIds=['seller'=>9101,'buyer'=>9102];
    $ids=['seller'=>'synthetic-retention-seller-0001','buyer'=>'synthetic-retention-buyer-0001'];
    $send = function ($who,$chatId,$requestId) use ($db,&$calls) {
        $payload = ['content'=>'synthetic retention fixture'];
        $writer=function()use($db,$who,$chatId,&$calls){
            $calls[$who]++;
            $db->prepare('INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(?,?,?)')->execute([$chatId,'synthetic retention fixture',$who==='seller'?7:0]);
            return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId()]];
        };
        if($who==='seller') return koshopExecuteIdempotentSellerReply($chatId,'text',$requestId,koshopSellerReplyPayloadHash('text',$payload),$writer);
        return koshopPublicIdempotencyExecute($db,$chatId,'text',$requestId,koshopPublicIdempotencyPayloadHash('text',$payload),$writer);
    };
    $first=[];
    foreach($chatIds as $who=>$chatId) $first[$who]=$send($who,$chatId,$ids[$who]);
    $age=$db->prepare('UPDATE lh_koshop_message_idempotency SET created_at=?,updated_at=? WHERE chat_id IN (?,?)');
    $age->execute([time()-2678400,time()-2678400,$chatIds['seller'],$chatIds['buyer']]);
    $send('seller',9103,'synthetic-unrelated-seller-0001');
    $send('buyer',9104,'synthetic-unrelated-buyer-0001');
    $lookup=['seller'=>koshopGetSellerReplyStatus($chatIds['seller'],'text',$ids['seller']),
        'buyer'=>koshopPublicIdempotencyStatus($db,$chatIds['buyer'],'text',$ids['buyer'])];
    foreach($chatIds as $who=>$chatId){
        $again=$send($who,$chatId,$ids[$who]);
        if($lookup[$who]['status']!=='committed'||$lookup[$who]['message']['id']!==$first[$who]['message']['id']
            ||empty($again['idempotentReplay'])||$again['message']!==$first[$who]['message'])
            throw new RuntimeException('Aged exact committed identity was not retained: '.$who);
        $count=$db->prepare('SELECT COUNT(*) FROM lh_msg WHERE chat_id=?');$count->execute([$chatId]);
        if((int)$count->fetchColumn()!==1||$calls[$who]!==2)throw new RuntimeException('Aged replay created another message');
    }
    echo json_encode(['retained'=>true,'seller'=>1,'buyer'=>1]);exit;
}
if ($mode === 'compact-retention') {
    require_once $root . '/modules/lhkoshopchat/public-idempotency.php';
    require_once $root . '/modules/lhkoshopchat/ledger-receipt-compaction.php';
    // Reuse only the two aged real MariaDB synthetic receipts from the
    // retention fixture. Protect both keys while compacting message content.
    $rows=$db->query('SELECT * FROM lh_koshop_message_idempotency WHERE chat_id IN (9101,9102) ORDER BY id')->fetchAll(PDO::FETCH_ASSOC);
    if(count($rows)!==2)throw new RuntimeException('Missing retention fixture');
    $cursor=(string)((int)$rows[0]['id']-1);
    $before=$rows;
    $snapshot=fn()=>$db->query('SELECT * FROM lh_koshop_message_idempotency WHERE chat_id IN (9101,9102) ORDER BY id')->fetchAll(PDO::FETCH_ASSOC);
    $dry=koshopCompactChatLedgerReceipts($db,time(),$cursor,2,false);
    if(!$dry['dry_run']||$dry['scanned']!==2||$dry['eligible']!==2||$dry['compacted']!==0||$snapshot()!==$before)
        throw new RuntimeException('Dry run changed the durable ledger');
    $apply=koshopCompactChatLedgerReceipts($db,time(),$cursor,2,true);
    if($apply['dry_run']||$apply['compacted']!==2||$apply['scanned']!==2||$apply['next_after_id']!==(string)$rows[1]['id'])
        throw new RuntimeException('Bounded old receipt compaction incomplete');
    $again=koshopCompactChatLedgerReceipts($db,time(),$cursor,2,true);
    if($again['already_archived']!==2||$again['compacted']!==0)throw new RuntimeException('Archived receipt changed during repeat');
    $after=$snapshot();
    foreach($after as $i=>$row){
        if($row['response_json']!==KOSHOP_LEDGER_ARCHIVED_JSON)throw new RuntimeException('Archived receipt still carries content');
        $original=$before[$i];unset($original['response_json']);unset($row['response_json']);
        if($row!==$original)throw new RuntimeException('Identity fence or audit times changed');
    }
    $seller=koshopGetSellerReplyStatus(9101,'text','synthetic-retention-seller-0001');
    $buyer=koshopPublicIdempotencyStatus($db,9102,'text','synthetic-retention-buyer-0001');
    if($seller!==['status'=>'archived','messageId'=>(string)$rows[0]['message_id']]||$buyer!==['status'=>'archived','messageId'=>(string)$rows[1]['message_id']])
        throw new RuntimeException('Archive status leaked data or lost native message reference');
    $noWriter=fn()=>throw new RuntimeException('Archived replay called physical writer');
    $content=['content'=>'synthetic retention fixture'];
    try{koshopExecuteIdempotentSellerReply(9101,'text','synthetic-retention-seller-0001',koshopSellerReplyPayloadHash('text',$content),$noWriter);throw new RuntimeException('Archived seller replay accepted');}
    catch(KoshopIdempotencyException $e){if($e->httpStatus!==409)throw $e;}
    try{koshopPublicIdempotencyExecute($db,9102,'text','synthetic-retention-buyer-0001',koshopPublicIdempotencyPayloadHash('text',$content),$noWriter);throw new RuntimeException('Archived buyer replay accepted');}
    catch(KoshopPublicIdempotencyException $e){if($e->httpStatus!==409)throw $e;}
    // Aged malformed, foreign, unconfirmed and oversized receipts all remain
    // unchanged for separate investigation; recent valid receipts stay full.
    $native=$db->prepare('INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(?,?,7)');
    $native->execute([9201,'synthetic oversized']);$largeId=(int)$db->lastInsertId();
    $native->execute([9202,'synthetic malformed']);$badId=(int)$db->lastInsertId();
    $age=time()-2678400;
    $insert=$db->prepare('INSERT INTO lh_koshop_message_idempotency(chat_id,action,request_id,payload_hash,message_id,response_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)');
    $extra=[
       [9201,'text','synthetic-compact-oversized-1',str_repeat('a',64),$largeId,json_encode(['ok'=>true,'message'=>['id'=>$largeId,'content'=>str_repeat('x',1048576)]],JSON_THROW_ON_ERROR),$age,$age],
       [9202,'text','synthetic-compact-malformed-1',str_repeat('a',64),$badId,'{}',$age,$age],
       [9203,'text','synthetic-compact-foreign-1',str_repeat('a',64),$badId,json_encode(['ok'=>true,'message'=>['id'=>$badId]],JSON_THROW_ON_ERROR),$age,$age],
       [9204,'text','synthetic-compact-pending-1',str_repeat('a',64),0,null,$age,$age],
    ];
    foreach($extra as $row)$insert->execute($row);
    $others=fn()=>$db->query('SELECT * FROM lh_koshop_message_idempotency WHERE chat_id IN (9103,9104,9201,9202,9203,9204) ORDER BY id')->fetchAll(PDO::FETCH_ASSOC);
    $otherBefore=$others();
    $blocked=koshopCompactChatLedgerReceipts($db,time(),$apply['next_after_id'],100,true);
    if($blocked['compacted']!==0||$blocked['blocked']!==4||$others()!==$otherBefore)
        throw new RuntimeException('Invalid, unconfirmed or recent row was changed');
    echo json_encode(['archived'=>true,'seller'=>1,'buyer'=>1,'blocked'=>4]);exit;
}
if ($mode === 'status-seed') {
    $response = ['ok' => true, 'message' => ['id' => 77, 'content' => 'Committed synthetic reply']];
    $db->prepare('INSERT INTO lh_msg(id,chat_id,msg,user_id) VALUES(77,?,?,7)')->execute([(int)$case,'Committed synthetic reply']);
    $stmt = $db->prepare('INSERT INTO lh_koshop_message_idempotency (chat_id, action, request_id, payload_hash, message_id, response_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    $stmt->execute([(int)$case, 'text', 'status-req-000000001', str_repeat('a', 64), 77, json_encode($response, JSON_THROW_ON_ERROR), time(), time()]);
    exit;
}
if ($mode === 'status') {
    echo json_encode(koshopGetSellerReplyStatus((int)$case, 'text', 'status-req-000000001'), JSON_THROW_ON_ERROR);
    exit;
}
if ($mode === 'status-missing') {
    echo json_encode(koshopGetSellerReplyStatus((int)$case, 'text', 'status-req-000000002'), JSON_THROW_ON_ERROR);
    exit;
}
if ($mode === 'authorization') {
    // The fixture database is isolated and created by this workflow.
    $db->exec('CREATE TABLE lh_chat (id BIGINT UNSIGNED PRIMARY KEY,user_id INT NOT NULL,dep_id INT NOT NULL,status INT NOT NULL,chat_variables TEXT) ENGINE=InnoDB');
    $db->exec("INSERT INTO lh_chat VALUES (200,8,1,1,'fresh')");
    $chat = new class {
        public int $id=200;
        public int $user_id=7;
        public string $chat_variables='stale';
        public function setState(array $row): void { $this->user_id=(int)$row['user_id']; $this->chat_variables=$row['chat_variables']; }
    };
    $create=function() use($db,$chat) {
        if ($chat->chat_variables!=='fresh') throw new RuntimeException('Chat snapshot was not refreshed under the lock');
        $db->exec("INSERT INTO lh_msg(chat_id,msg) VALUES(200,'authorized fixture')");
        return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId()]];
    };
    $run=function() use($chat,$create) {
        try { return koshopExecuteIdempotentSellerReply(200,'text','seller-transfer-auth-0001',koshopSellerReplyPayloadHash('text',['content'=>'fixture']),$create,koshopSellerReplyAuthorizer($chat,7)); }
        catch (KoshopIdempotencyException $e) { return ['status'=>$e->httpStatus]; }
    };
    $denied=$run();
    if (($denied['status']??null)!==404 || (int)$db->query('SELECT COUNT(*) FROM lh_koshop_message_idempotency WHERE chat_id=200')->fetchColumn()!==0) throw new RuntimeException('Stale seller reservation was not rejected');
    $db->exec('UPDATE lh_chat SET user_id=7 WHERE id=200');
    $sent=$run();
    if (empty($sent['ok'])) throw new RuntimeException('Current seller could not send');
    $db->exec('UPDATE lh_chat SET status=2 WHERE id=200');
    $closed=$run();
    $db->exec('UPDATE lh_chat SET status=1,user_id=8 WHERE id=200');
    $transferred=$run();
    if (($closed['status']??null)!==403 || ($transferred['status']??null)!==404 || (int)$db->query('SELECT COUNT(*) FROM lh_msg WHERE chat_id=200')->fetchColumn()!==1) throw new RuntimeException('Cached reply escaped authorization');
    foreach(['seller-transfer-auth-0001','seller-transfer-auth-missing'] as $lookup){
        try{koshopGetSellerReplyStatus(200,'text',$lookup,7);throw new RuntimeException('Transferred seller received send status');}
        catch(KoshopIdempotencyException $e){if($e->httpStatus!==404)throw $e;}
    }
    if(koshopGetSellerReplyStatus(200,'text','seller-transfer-auth-0001',8)['status']!=='committed'
        || koshopGetSellerReplyStatus(200,'text','seller-transfer-auth-missing',8)['status']!=='not_found')throw new RuntimeException('Current operator status lookup failed');
    $cached=$db->prepare("UPDATE lh_koshop_message_idempotency SET response_json=? WHERE chat_id=200 AND request_id='seller-transfer-auth-0001'");
    $cached->execute([json_encode(['ok'=>true,'message'=>['id'=>$sent['message']['id']+1000]],JSON_THROW_ON_ERROR)]);
    try{koshopGetSellerReplyStatus(200,'text','seller-transfer-auth-0001',8);throw new RuntimeException('Corrupt status unexpectedly returned');}
    catch(RuntimeException $e){if($e->getMessage()!=='Stored seller message idempotency response is invalid')throw $e;}
    $cached->execute([json_encode($sent,JSON_THROW_ON_ERROR)]);
    if(koshopGetSellerReplyStatus(200,'text','seller-transfer-auth-0001',8)['message']['id']!==$sent['message']['id'])throw new RuntimeException('Restored seller status failed');
    $variablesStart=strpos($source,'function koshopSafeProp(');
    $variablesEnd=strpos($source,'function ',strpos($source,'function koshopChatVariables(')+strlen('function '));
    eval(substr($source,$variablesStart,$variablesEnd-$variablesStart));
    $db->exec("UPDATE lh_chat SET user_id=8,status=1,chat_variables='{\"koshop_user_id\":\"7\",\"koshop_identity_verified\":1}' WHERE id=200");
    $cardCalls=0;$cardKey='seller-maria-order-scope-001';$cardHash=koshopSellerReplyPayloadHash('card',['orderId'=>'fixture']);
    $cardWriter=function()use($db,&$cardCalls){
        $cardCalls++;
        $db->exec("INSERT INTO lh_msg(chat_id,msg) VALUES(200,'synthetic locked card')");
        return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId()]];
    };
    try{koshopExecuteIdempotentSellerReply(200,'card',$cardKey,$cardHash,$cardWriter,koshopSellerReplyAuthorizer($chat,8,['kind'=>'registered','userId'=>'42']));throw new RuntimeException('Wrong locked buyer was allowed');}
    catch(KoshopIdempotencyException $e){if($e->httpStatus!==403)throw $e;}
    if($cardCalls!==0)throw new RuntimeException('Denied card wrote a message');
    $sentCard=koshopExecuteIdempotentSellerReply(200,'card',$cardKey,$cardHash,$cardWriter,koshopSellerReplyAuthorizer($chat,8,['kind'=>'registered','userId'=>'7']));
    if($sentCard['ok']!==true||$cardCalls!==1)throw new RuntimeException('Current buyer scope could not send');
    $db->exec("UPDATE lh_chat SET chat_variables='{\"koshop_user_id\":\"8\",\"koshop_identity_verified\":1}' WHERE id=200");
    try{koshopExecuteIdempotentSellerReply(200,'card',$cardKey,$cardHash,$cardWriter,koshopSellerReplyAuthorizer($chat,8,['kind'=>'registered','userId'=>'7']));throw new RuntimeException('Wrong buyer scope received cached replay');}
    catch(KoshopIdempotencyException $e){if($e->httpStatus!==403)throw $e;}
    if($cardCalls!==1)throw new RuntimeException('Denied card replay created a message');
    // Even internally consistent corruption must not cross a conversation or sender boundary.
    $foreign=$db->prepare('INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(?,?,?)');
    $corrupt=$db->prepare('UPDATE lh_koshop_message_idempotency SET message_id=?,response_json=? WHERE chat_id=200 AND action=\'card\' AND request_id=?');
    $db->exec("UPDATE lh_chat SET chat_variables='{\"koshop_user_id\":\"7\",\"koshop_identity_verified\":1}' WHERE id=200");
    foreach([[201,8],[200,0]] as [$otherChat,$otherUser]){
        $foreign->execute([$otherChat,'synthetic other',$otherUser]);$wrong=(int)$db->lastInsertId();
        $corrupt->execute([$wrong,json_encode(['ok'=>true,'message'=>['id'=>$wrong]],JSON_THROW_ON_ERROR),$cardKey]);
        try{koshopGetSellerReplyStatus(200,'card',$cardKey,8);throw new LogicException('Wrong message was visible');}
        catch(RuntimeException $e){if($e->getMessage()!=='Stored seller message idempotency response is invalid')throw $e;}
        try{koshopExecuteIdempotentSellerReply(200,'card',$cardKey,$cardHash,$cardWriter,koshopSellerReplyAuthorizer($chat,8,['kind'=>'registered','userId'=>'7']));throw new LogicException('Wrong message replayed');}
        catch(RuntimeException $e){if($e->getMessage()!=='Stored seller message idempotency response is invalid')throw $e;}
        if($cardCalls!==1)throw new RuntimeException('Corrupt ledger must not write again');
    }
    // Actual InnoDB legacy seller card replay with mutable metadata.
    $db->exec("INSERT INTO lh_chat VALUES (202,8,1,1,'{}')");
    $cardChat=new class {
        public int $id=202;
        public function setState(array $row): void {}
    };
    $cardAuth=koshopSellerReplyAuthorizer($cardChat,8);
    $payload=['koshopType'=>'product_card','productId'=>'42','title'=>'Original','price'=>'1.00'];
    $changed=['koshopType'=>'product_card','productId'=>'42','title'=>'Changed','price'=>'2.00'];
    $intent=['type'=>'product_card','id'=>'42'];$request='mariadb-seller-card-0001';
    $original=koshopExecuteIdempotentSellerReply(202,'card',$request,koshopSellerReplyPayloadHash('card',$payload),function()use($db,$payload){
        $insert=$db->prepare('INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(?,?,8)');
        $insert->execute([202,json_encode($payload)]);
        return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId(),'sender'=>'seller','type'=>'product_card','card'=>$payload]];
    },$cardAuth);
    $replayed=koshopExecuteIdempotentSellerReply(202,'card',$request,koshopSellerReplyPayloadHash('card',$changed),
        function(){throw new LogicException('Changed metadata must not write a second seller card');},$cardAuth,$intent);
    if(empty($replayed['idempotentReplay'])||$replayed['message']!==$original['message']||(int)$db->query('SELECT COUNT(*) FROM lh_msg WHERE chat_id=202')->fetchColumn()!==1)throw new RuntimeException('Seller card replay must return original exactly once');
    try{koshopExecuteIdempotentSellerReply(202,'card',$request,koshopSellerReplyPayloadHash('card',$changed),fn()=>[], $cardAuth,['type'=>'product_card','id'=>'43']);throw new LogicException('Wrong seller card received replay');}
    catch(KoshopIdempotencyException $e){if($e->httpStatus!==409)throw $e;}
    $db->exec('UPDATE lh_chat SET user_id=9 WHERE id=202');
    try{koshopExecuteIdempotentSellerReply(202,'card',$request,koshopSellerReplyPayloadHash('card',$changed),fn()=>[],$cardAuth,$intent);throw new LogicException('Transferred operator received replay');}
    catch(KoshopIdempotencyException $e){if($e->httpStatus!==404)throw $e;}
    echo json_encode(['authorized'=>true]);
    exit;
}
if ($mode === 'init') {
    if ((int)$db->query("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()")->fetchColumn() !== 0) {
        throw new RuntimeException('Fixture database must be empty');
    }
    $db->exec(sellerIdempotencySchema($root));
    $db->exec('CREATE TABLE lh_msg (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, chat_id BIGINT UNSIGNED NOT NULL, msg TEXT NOT NULL, user_id BIGINT UNSIGNED NOT NULL DEFAULT 7) ENGINE=InnoDB');
    exit;
}
$chatId = (int)$case;
if ($mode === 'verify') {
    $messages = $db->prepare('SELECT id, msg FROM lh_msg WHERE chat_id = ?');
    $messages->execute([$chatId]);
    $ledger = $db->prepare('SELECT request_id, message_id FROM lh_koshop_message_idempotency WHERE chat_id = ?');
    $ledger->execute([$chatId]);
    echo json_encode([$messages->fetchAll(PDO::FETCH_ASSOC), $ledger->fetchAll(PDO::FETCH_ASSOC)], JSON_THROW_ON_ERROR);
    exit;
}
if ($mode === 'check-lock') {
    $follower = (int)file_get_contents($folder . '/follower-connection');
    $threads = $db->query('SHOW FULL PROCESSLIST')->fetchAll(PDO::FETCH_ASSOC);
    foreach ($threads as $thread) {
        if ((int)$thread['Id'] === $follower && (float)($thread['Time'] ?? 0) >= 1
            && preg_match('/^(DELETE|INSERT).*lh_koshop_message_idempotency/i', (string)$thread['Info'])) {
            echo json_encode(true);
            exit;
        }
    }
    echo json_encode(false);
    exit;
}
$content = $mode === 'conflict' ? 'Different synthetic payload' : 'Synthetic payload';
if ($id === 'B') {
    file_put_contents($folder . '/follower-connection.tmp', (string)$db->query('SELECT CONNECTION_ID()')->fetchColumn());
    rename($folder . '/follower-connection.tmp', $folder . '/follower-connection');
}
try {
    $result = koshopExecuteIdempotentSellerReply($chatId, 'text', 'test-req-000000001', koshopSellerReplyPayloadHash('text', ['content' => $content]),
        function () use ($db, $mode, $folder, $content, $id, $chatId): array {
            touch($folder.'/callback-'.$id);
            $stmt = $db->prepare('INSERT INTO lh_msg(chat_id,msg) VALUES(?,?)');
            $stmt->execute([$chatId, $content]);
            $messageId = (int)$db->lastInsertId();
            if ($id === 'A' && $mode !== 'lost-response') {
                $until = microtime(true) + 7;
                do {
                    clearstatcache();
                    if (file_exists($folder.'/release')) break;
                    usleep(1000);
                } while (microtime(true) < $until);
                if (!file_exists($folder.'/release')) throw new RuntimeException('local fixture timed out');
                if ($mode === 'rollback') throw new RuntimeException('synthetic callback failure');
            }
            return ['ok' => true, 'message' => ['id' => $messageId, 'content' => $content]];
        });
    if ($mode === 'lost-response') {
        // Simulate a committed request whose HTTP response is lost when the worker is killed.
        file_put_contents($folder . '/committed', '1');
        $until = microtime(true) + 10;
        do {
            clearstatcache();
            if (file_exists($folder . '/release-lost')) break;
            usleep(1000);
        } while (microtime(true) < $until);
        if (!file_exists($folder . '/release-lost')) throw new RuntimeException('lost-response fixture timed out');
    }
    echo json_encode($result);
} catch (KoshopIdempotencyException $e) {
    echo json_encode(['status' => $e->httpStatus]);
} catch (RuntimeException $e) {
    if ($e->getMessage() !== 'synthetic callback failure') throw $e;
    echo json_encode(['rolledBack' => true]);
}
