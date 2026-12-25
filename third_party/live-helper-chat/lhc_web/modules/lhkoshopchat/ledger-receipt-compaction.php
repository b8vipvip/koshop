<?php
/**
 * Explicit, bounded chat ledger receipt minimization. Never remove an
 * identity row, payload digest, original message pointer or creation time.
 * Default is observational/dry-run. Only an approved operator may apply.
 */
const KOSHOP_LEDGER_ARCHIVED_JSON = '{"koshopLedgerArchived":1}';

function koshopLedgerCompactInteger($value, bool $zero = false): ?string {
    if (!is_int($value) && !is_string($value)) return null;
    $value=(string)$value;
    if (!preg_match($zero?'/^(0|[1-9][0-9]*)$/D':'/^[1-9][0-9]*$/D',$value)) return null;
    $max=(string)PHP_INT_MAX;
    if (strlen($value)>strlen($max)||strlen($value)===strlen($max)&&strcmp($value,$max)>0) return null;
    return $value;
}
function koshopLedgerCompactRead(PDO $db, string $sql, array $params): PDOStatement {
    $stmt=$db->prepare($sql);
    if($stmt===false||$stmt->execute($params)!==true) throw new RuntimeException('Ledger compaction query failed');
    return $stmt;
}
function koshopLedgerCompactFetch(PDOStatement $stmt) {
    $row=$stmt->fetch(PDO::FETCH_ASSOC);
    if ($row===false&&$stmt->errorCode()!==null&&$stmt->errorCode()!=='00000')
        throw new RuntimeException('Ledger compaction read failed');
    $stmt->closeCursor();
    return $row;
}

/**
 * Cursor counts rows examined, not only those compacted. The primary-key
 * range bounds work even if earlier rows are young, invalid or archived.
 * Resume from next_after_id; a later sweep may reset to zero after reaching
 * the end. No automatic scheduling or persistent checkpoint is introduced.
 */
function koshopCompactChatLedgerReceipts(PDO $db, int $now, $afterId = '0', int $limit = 100, bool $apply = false): array {
    if($db->inTransaction()) throw new RuntimeException('Ledger compaction needs its own connection context');
    $cursor=koshopLedgerCompactInteger($afterId,true);
    if($cursor===null||$limit<1||$limit>100||$now<2592000) throw new InvalidArgumentException('Invalid ledger compaction bounds');
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    if(!in_array($driver,array('mysql','sqlite'),true)) throw new RuntimeException('Unsupported ledger compaction driver');
    $bytes=$driver==='mysql'?'OCTET_LENGTH(response_json)':'LENGTH(CAST(response_json AS BLOB))';
    $binary=$driver==='mysql'?'BINARY response_json = BINARY ?':'CAST(response_json AS BLOB) = CAST(? AS BLOB)';
    $keyBinary=$driver==='mysql'?'BINARY request_id = BINARY ?':'CAST(request_id AS BLOB) = CAST(? AS BLOB)';
    $actionBinary=$driver==='mysql'?'BINARY action = BINARY ?':'CAST(action AS BLOB) = CAST(? AS BLOB)';
    $digestBinary=$driver==='mysql'?'BINARY payload_hash = BINARY ?':'CAST(payload_hash AS BLOB) = CAST(? AS BLOB)';
    $cutoff=$now-2592000;
    $maximumBytes=1048576;
    $result=['dry_run'=>!$apply,'scanned'=>0,'eligible'=>0,'compacted'=>0,'already_archived'=>0,'retained'=>0,'blocked'=>0,'changed'=>0,'next_after_id'=>$cursor,'has_more'=>false];
    $locked=false;
    $lockName='koshop_chat_ledger_receipt_compaction';
    try {
        if($apply&&$driver==='mysql'){
            $lockStmt=koshopLedgerCompactRead($db,'SELECT GET_LOCK(?, 0)',[$lockName]);
            $lock=$lockStmt->fetchColumn();$lockStmt->closeCursor();
            if($lock!==1&&$lock!=='1') throw new RuntimeException('Ledger compaction lock unavailable');
            $locked=true;
        }
        $scan=koshopLedgerCompactRead($db,
          'SELECT id,chat_id,action,request_id,payload_hash,message_id,created_at,'.$bytes.' AS receipt_bytes FROM lh_koshop_message_idempotency WHERE id > ? ORDER BY id ASC LIMIT '.$limit,
          [(int)$cursor]);
        // Only bounded metadata is buffered (never full receipt text).
        $rows=$scan->fetchAll(PDO::FETCH_ASSOC);
        if(!is_array($rows)||($scan->errorCode()!==null&&$scan->errorCode()!=='00000'))
            throw new RuntimeException('Ledger compaction scan failed');
        $scan->closeCursor();
        foreach($rows as $row){
            $id=koshopLedgerCompactInteger($row['id']??null);
            if($id===null)throw new RuntimeException('Invalid ledger cursor in stored row');
            $result['scanned']++;$result['next_after_id']=$id;
            $created=koshopLedgerCompactInteger($row['created_at']??null);
            $chatId=koshopLedgerCompactInteger($row['chat_id']??null);
            $msgId=koshopLedgerCompactInteger($row['message_id']??null);
            // Keep unknown/in-progress and corrupted identities whole.
            $action=$row['action']??null;$request=$row['request_id']??null;$digest=$row['payload_hash']??null;
            $public=in_array($action,['public_text','public_card','public_media'],true);
            if($created===null||$chatId===null||$msgId===null||(!$public&&!in_array($action,['text','card','media'],true))
                ||!is_string($request)||!preg_match('/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/D',$request)
                ||!is_string($digest)||!preg_match('/^[a-f0-9]{64}$/D',$digest)){
                $result['blocked']++;continue;
            }
            if((int)$created>$cutoff){$result['retained']++;continue;}
            $size=koshopLedgerCompactInteger($row['receipt_bytes']??null);
            if($size===null||(int)$size>$maximumBytes){$result['blocked']++;continue;}
            // Recheck the bound when fetching the actual bytes, in case a
            // concurrent repair changed the receipt after the metadata scan.
            $receipt=koshopLedgerCompactRead($db,
             'SELECT response_json FROM lh_koshop_message_idempotency WHERE id=? AND '.$bytes.' <= ?',
             [(int)$id,$maximumBytes]);
            $data=koshopLedgerCompactFetch($receipt);
            $raw=$data['response_json']??null;
            if($raw===KOSHOP_LEDGER_ARCHIVED_JSON){$result['already_archived']++;continue;}
            if(!is_string($raw)||strlen($raw)>$maximumBytes){$result['blocked']++;continue;}
            $decoded=json_decode($raw,true,512,JSON_BIGINT_AS_STRING);
            if(!is_array($decoded)||($decoded['ok']??null)!==true||!is_array($decoded['message']??null)
                ||koshopLedgerCompactInteger($decoded['message']['id']??null)!==$msgId){
                $result['blocked']++;continue;
            }
            $message=koshopLedgerCompactFetch(koshopLedgerCompactRead($db,'SELECT chat_id,user_id FROM lh_msg WHERE id=? LIMIT 1',[(int)$msgId]));
            $owner=koshopLedgerCompactInteger($message['user_id']??null,true);
            if(!is_array($message)||koshopLedgerCompactInteger($message['chat_id']??null)!==$chatId
                ||$owner===null||($public?$owner!=='0':$owner==='0')){
                $result['blocked']++;continue;
            }
            $result['eligible']++;
            if(!$apply)continue;
            // Only replace the exact verified receipt, if the identity and
            // message ownership still agree in the current atomic statement.
            $sender=$public?'m.user_id=0':'m.user_id>0';
            $update=koshopLedgerCompactRead($db,
              'UPDATE lh_koshop_message_idempotency SET response_json=? WHERE id=? AND chat_id=? AND '.$actionBinary.' AND '.$keyBinary.' AND '.$digestBinary.' AND message_id=? AND created_at=? AND '.$binary
              .' AND EXISTS (SELECT 1 FROM lh_msg m WHERE m.id=? AND m.chat_id=? AND '.$sender.')',
              [KOSHOP_LEDGER_ARCHIVED_JSON,(int)$id,(int)$chatId,$action,$request,$digest,(int)$msgId,(int)$created,$raw,(int)$msgId,(int)$chatId]);
            if($update->rowCount()===1)$result['compacted']++;
            elseif($update->rowCount()===0)$result['changed']++;
            else throw new RuntimeException('Unexpected ledger compaction update count');
        }
        $result['has_more']=$result['scanned']===$limit;
        return $result;
    }finally{
        if($locked){
            try{koshopLedgerCompactRead($db,'SELECT RELEASE_LOCK(?)',[$lockName]);}
            catch(Throwable $e){error_log('[koshopchat] Ledger compaction lock release not confirmed');}
        }
    }
}
