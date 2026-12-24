<?php
declare(strict_types=1);
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-idempotency.php';

[$script, $folder, $mode, $actor, $case, $kind] = array_pad($argv, 6, '');
$root = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web';

function publicMariaSchema(string $root): string {
    $ddls = array();
    foreach (array('cli/lib/install.php', 'lib/core/lhcore/lhupdate.php') as $file) {
        $contents = file_get_contents($root . '/' . $file);
        $count = preg_match_all('/CREATE TABLE IF NOT EXISTS `lh_koshop_message_idempotency`[^"]+?;/', $contents, $matches);
        if ($count !== 1) throw new RuntimeException('Expected one public idempotency ledger schema in ' . $file);
        $ddls[] = str_replace('\\n', "\n", $matches[0][0]);
    }
    if ($ddls[0] !== $ddls[1]) throw new RuntimeException('Install and migration public idempotency schemas differ');
    return $ddls[0];
}
function publicMariaDb(): PDO {
    $db = new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_send_ci;charset=utf8mb4',
        'send_fixture', 'send_fixture_password', array(
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_EMULATE_PREPARES => false
        ));
    if ($db->query('SELECT DATABASE()')->fetchColumn() !== 'koshop_send_ci') throw new RuntimeException('Wrong public idempotency fixture database');
    $db->exec('SET SESSION innodb_lock_wait_timeout = 8');
    return $db;
}
function publicMariaExecute(PDO $db, int $chatId, string $kind, string $requestId, string $payload, callable $writer): array {
    $hash = koshopPublicIdempotencyPayloadHash($kind, array('content' => $payload));
    if ($kind !== 'media') {
        return koshopPublicIdempotencyExecute($db, $chatId, $kind, $requestId, $hash, $writer);
    }
    $db->beginTransaction();
    try {
        $response = koshopPublicIdempotencyExecuteInTransaction($db, $chatId, $kind, $requestId, $hash, $writer);
        $db->commit();
        return $response;
    } catch (Throwable $e) {
        if ($db->inTransaction()) $db->rollBack();
        throw $e;
    }
}

if ($mode === 'schema') {
    echo publicMariaSchema($root), PHP_EOL;
    exit;
}
$db = publicMariaDb();
if ($mode === 'locked-session') {
    $db->exec('CREATE TEMPORARY TABLE lh_chat (id BIGINT UNSIGNED PRIMARY KEY,hash VARCHAR(80) NOT NULL,chat_variables TEXT) ENGINE=InnoDB');
    $db->exec("INSERT INTO lh_chat VALUES (9000,'new-hash','fresh')");
    $chat=new class {
        public int $id=9000;
        public string $hash='old-hash';
        public string $chat_variables='stale';
        public function setState(array $row): void { $this->hash=$row['hash']; $this->chat_variables=$row['chat_variables']; }
    };
    $create=function() use($db,$chat) {
        if ($chat->chat_variables!=='fresh') throw new RuntimeException('Locked chat not refreshed');
        $db->exec("INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(9000,'authorized fixture',0)");
        return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId()]];
    };
    $run=function() use($db,$chat,$create) {
        try { return koshopPublicIdempotencyExecute($db,9000,'text','buyer-locked-auth-0001',koshopPublicIdempotencyPayloadHash('text',['content'=>'fixture']),$create,koshopPublicReplyAuthorizer($chat,'old-hash')); }
        catch (KoshopPublicIdempotencyException $e) { return ['status'=>$e->httpStatus]; }
    };
    if (($run()['status']??null)!==403 || (int)$db->query('SELECT COUNT(*) FROM lh_koshop_message_idempotency WHERE chat_id=9000')->fetchColumn()!==0) throw new RuntimeException('Denied buyer send left a reservation');
    $db->exec("UPDATE lh_chat SET hash='old-hash' WHERE id=9000");
    if (empty($run()['ok'])) throw new RuntimeException('Authorized buyer could not send');
    $db->exec("UPDATE lh_chat SET hash='new-hash' WHERE id=9000");
    if (($run()['status']??null)!==403 || (int)$db->query('SELECT COUNT(*) FROM lh_msg WHERE chat_id=9000')->fetchColumn()!==1) throw new RuntimeException('Revoked buyer received replay');
    foreach(['buyer-locked-auth-0001','buyer-locked-auth-missing'] as $lookup){
        try{ koshopPublicIdempotencyStatus($db,9000,'text',$lookup,'old-hash'); throw new RuntimeException('Revoked status query unexpectedly returned'); }
        catch(KoshopPublicIdempotencyException $e){if($e->httpStatus!==403)throw $e;}
    }
    $current=koshopPublicIdempotencyStatus($db,9000,'text','buyer-locked-auth-0001','new-hash');
    if (($current['status']??null)!=='committed' || koshopPublicIdempotencyStatus($db,9000,'text','buyer-locked-auth-missing','new-hash')['status']!=='not_found') throw new RuntimeException('Current authorization status lookup failed');
    $cached=$db->prepare("UPDATE lh_koshop_message_idempotency SET response_json=? WHERE chat_id=9000 AND request_id='buyer-locked-auth-0001'");
    $cached->execute([json_encode(['ok'=>true,'message'=>['id'=>$current['message']['id']+1000]],JSON_THROW_ON_ERROR)]);
    try{koshopPublicIdempotencyStatus($db,9000,'text','buyer-locked-auth-0001','new-hash');throw new RuntimeException('Corrupt status unexpectedly returned');}
    catch(RuntimeException $e){if($e->getMessage()!=='Stored public message idempotency response is invalid')throw $e;}
    $cached->execute([json_encode(['ok'=>true,'message'=>$current['message']],JSON_THROW_ON_ERROR)]);
    if(koshopPublicIdempotencyStatus($db,9000,'text','buyer-locked-auth-0001','new-hash')['message']['id']!==$current['message']['id'])throw new RuntimeException('Restored buyer status failed');
    $foreign=$db->prepare('INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(?,?,?)');
    $corrupt=$db->prepare("UPDATE lh_koshop_message_idempotency SET message_id=?,response_json=? WHERE chat_id=9000 AND action='public_text' AND request_id='buyer-locked-auth-0001'");
    foreach([[9001,0],[9000,7]] as [$foreignChat,$foreignUser]){
        $foreign->execute([$foreignChat,'other synthetic fixture',$foreignUser]);$wrong=(int)$db->lastInsertId();
        $corrupt->execute([$wrong,json_encode(['ok'=>true,'message'=>['id'=>$wrong]],JSON_THROW_ON_ERROR)]);
        try{koshopPublicIdempotencyStatus($db,9000,'text','buyer-locked-auth-0001','new-hash');throw new LogicException('Wrong buyer status was returned');}
        catch(RuntimeException $e){if($e->getMessage()!=='Stored public message idempotency response is invalid')throw $e;}
        try{koshopPublicIdempotencyExecute($db,9000,'text','buyer-locked-auth-0001',koshopPublicIdempotencyPayloadHash('text',['content'=>'fixture']),function(){throw new LogicException('Corrupt buyer replay must never write');},koshopPublicReplyAuthorizer($chat,'new-hash'));throw new LogicException('Wrong buyer message replayed');}
        catch(RuntimeException $e){if($e->getMessage()!=='Stored public message idempotency response is invalid')throw $e;}
    }
    // Actual InnoDB legacy card replay: metadata may change after commit.
    $db->exec("INSERT INTO lh_chat VALUES (9002,'fixture-card-hash','{}')");
    $cardChat=new class {
        public int $id=9002;
        public function setState(array $row): void {}
    };
    $cardAuth=koshopPublicReplyAuthorizer($cardChat,'fixture-card-hash');
    $payload=['koshopType'=>'product_card','productId'=>'42','title'=>'Original','price'=>'1.00'];
    $changed=['koshopType'=>'product_card','productId'=>'42','title'=>'Changed','price'=>'2.00'];
    $intent=['type'=>'product_card','id'=>'42'];$request='mariadb-card-replay-0001';
    $original=koshopPublicIdempotencyExecute($db,9002,'card',$request,koshopPublicIdempotencyPayloadHash('card',$payload),function()use($db,$payload){
        $insert=$db->prepare('INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(?,?,0)');
        $insert->execute([9002,json_encode($payload)]);
        return ['ok'=>true,'message'=>['id'=>(int)$db->lastInsertId(),'sender'=>'buyer','type'=>'product_card','card'=>$payload]];
    },$cardAuth);
    $cached=koshopPublicReplayCommittedCard($db,9002,$request,$intent,$cardAuth);
    if(empty($cached['idempotentReplay'])||$cached['message']!==$original['message'])throw new RuntimeException('Existing card metadata replay failed');
    $replayed=koshopPublicIdempotencyExecute($db,9002,'card',$request,koshopPublicIdempotencyPayloadHash('card',$changed),
        function(){throw new LogicException('Changed metadata must not create a second card');},$cardAuth,$intent);
    if(empty($replayed['idempotentReplay'])||$replayed['message']!==$original['message']||(int)$db->query('SELECT COUNT(*) FROM lh_msg WHERE chat_id=9002')->fetchColumn()!==1)throw new RuntimeException('Changed card retry was not exactly once');
    try{koshopPublicReplayCommittedCard($db,9002,$request,['type'=>'product_card','id'=>'43'],$cardAuth);throw new LogicException('Different card received stored result');}
    catch(KoshopPublicIdempotencyException $e){if($e->httpStatus!==409)throw $e;}
    $db->exec("UPDATE lh_chat SET hash='rotated' WHERE id=9002");
    try{koshopPublicReplayCommittedCard($db,9002,$request,$intent,$cardAuth);throw new LogicException('Revoked card replay');}
    catch(KoshopPublicIdempotencyException $e){if($e->httpStatus!==403)throw $e;}
    echo json_encode(['authorized'=>true]);
    exit;
}
if ($mode === 'init') {
    $ledgerExists = (bool)$db->query("SHOW TABLES LIKE 'lh_koshop_message_idempotency'")->fetchColumn();
    $messagesExist = (bool)$db->query("SHOW TABLES LIKE 'lh_msg'")->fetchColumn();
    if (!$ledgerExists) $db->exec(publicMariaSchema($root));
    if (!$messagesExist) {
        $db->exec('CREATE TABLE lh_msg (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, chat_id BIGINT UNSIGNED NOT NULL, msg TEXT NOT NULL, user_id BIGINT UNSIGNED NOT NULL DEFAULT 0) ENGINE=InnoDB');
    }
    exit;
}
$chatId = 7000 + (int)$case;
$requestId = 'public-req-' . (int)$case . '-0000000000';
if ($mode === 'verify') {
    $messages = $db->prepare('SELECT id, msg FROM lh_msg WHERE chat_id = ?');
    $messages->execute(array($chatId));
    $ledger = $db->prepare('SELECT request_id, action, message_id FROM lh_koshop_message_idempotency WHERE chat_id = ?');
    $ledger->execute(array($chatId));
    echo json_encode(array($messages->fetchAll(PDO::FETCH_ASSOC), $ledger->fetchAll(PDO::FETCH_ASSOC)), JSON_THROW_ON_ERROR);
    exit;
}
if ($mode === 'status') {
    echo json_encode(koshopPublicIdempotencyStatus($db, $chatId, $kind, $requestId), JSON_THROW_ON_ERROR);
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
if ($actor === 'B') {
    file_put_contents($folder . '/follower-connection.tmp', (string)$db->query('SELECT CONNECTION_ID()')->fetchColumn());
    rename($folder . '/follower-connection.tmp', $folder . '/follower-connection');
}
$content = $mode === 'conflict' ? 'Different public payload' : 'Synthetic public payload';
try {
    $response = publicMariaExecute($db, $chatId, $kind, $requestId, $content,
        function () use ($db, $mode, $folder, $actor, $content, $chatId): array {
            touch($folder . '/callback-' . $actor);
            $insert = $db->prepare('INSERT INTO lh_msg(chat_id,msg,user_id) VALUES(?,?,0)');
            $insert->execute(array($chatId, $content));
            $messageId = (int)$db->lastInsertId();
            if ($actor === 'A' && $mode !== 'lost-response') {
                $deadline = microtime(true) + 7;
                do {
                    clearstatcache();
                    if (file_exists($folder . '/release')) break;
                    usleep(1000);
                } while (microtime(true) < $deadline);
                if (!file_exists($folder . '/release')) throw new RuntimeException('public fixture timed out');
                if ($mode === 'rollback') throw new RuntimeException('synthetic public callback failure');
            }
            return array('ok' => true, 'message' => array('id' => $messageId, 'content' => $content));
        });
    if ($mode === 'lost-response') {
        file_put_contents($folder . '/committed', '1');
        $deadline = microtime(true) + 10;
        do {
            clearstatcache();
            if (file_exists($folder . '/release-lost')) break;
            usleep(1000);
        } while (microtime(true) < $deadline);
        if (!file_exists($folder . '/release-lost')) throw new RuntimeException('public lost-response fixture timed out');
    }
    echo json_encode($response, JSON_THROW_ON_ERROR);
} catch (KoshopPublicIdempotencyException $e) {
    echo json_encode(array('status' => $e->httpStatus), JSON_THROW_ON_ERROR);
} catch (RuntimeException $e) {
    if ($e->getMessage() !== 'synthetic public callback failure') throw $e;
    echo json_encode(array('rolledBack' => true), JSON_THROW_ON_ERROR);
}
