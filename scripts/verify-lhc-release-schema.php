<?php
/**
 * Read-only KoShop release evidence helper.
 * Include only in an operator-authorized, bootstrapped CLI/runtime with the
 * intended LHC database connection. No connection secrets or live row data
 * are printed, and no DDL, UPDATE, INSERT, DELETE or version bump is executed.
 */
require_once __DIR__ . '/../third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php';

function koshopVerifyLhcReleaseSchema($db, $comparisonKey = null) {
    $checks = array();
    $run = static function($name, $check) use (&$checks) {
        try { $checks[$name] = $check() === true; }
        catch (Throwable $e) { $checks[$name] = false; }
    };
    $query = static function($sql) use ($db) {
        $stmt = $db->query($sql);
        if (!$stmt) throw new RuntimeException('schema metadata unavailable');
        return $stmt;
    };
    // Transactional sends depend on the base chat/message tables as well as ledger.
    foreach (array('lh_chat','lh_msg','lh_chat_config','lh_users','lh_userdep') as $table) {
        $run('engine_' . $table, static function() use($query,$table) {
            $row = $query("SHOW TABLE STATUS WHERE Name = '" . $table . "'")->fetch(PDO::FETCH_ASSOC);
            $row = is_array($row) ? array_change_key_case($row, CASE_LOWER) : array();
            return strtolower((string)($row['engine'] ?? '')) === 'innodb';
        });
    }
    // Validate the minimum native LHC columns referenced by KoShop's
    // send/read/authorization paths. In particular, the native chat table
    // intentionally has no required SQL identifier or user_status_front
    // column; the latter is derived from native presence/status fields. This is not a
    // substitute for the upstream updater's complete schema validation.
    $requiredNativeColumns = array(
        'lh_chat'=>array('id','nick','status','user_id','dep_id','hash','time','user_status','last_msg_id','last_op_msg_time','support_informed','chat_variables','has_unread_messages','has_unread_op_messages','cls_us','device_type','uagent','lsync','status_sub'),
        'lh_msg'=>array('id','chat_id','user_id','time','msg','meta_msg','name_support','del_st'),
        'lh_chat_config'=>array('identifier','value','type','hidden','explain'),
        'lh_users'=>array('id','username','disabled','all_departments','cache_version','chat_nickname'),
        'lh_userdep'=>array('id','user_id','dep_id','ro')
    );
    foreach ($requiredNativeColumns as $table=>$required) {
        $run('native_columns_'.$table,static function()use($query,$table,$required){
            $rows=$query('SHOW COLUMNS FROM `'.$table.'`')->fetchAll(PDO::FETCH_ASSOC);
            if(!is_array($rows))return false;
            $present=array();
            foreach($rows as $row){
                if(!is_array($row))return false;
                $row=array_change_key_case($row,CASE_LOWER);
                if(!is_string($row['field']??null)||$row['field']==='')return false;
                $present[]=$row['field'];
            }
            return count(array_diff($required,$present))===0;
        });
    }
    foreach (array('lh_koshop_message_idempotency','lh_koshop_media_uploads','lh_koshop_unread_cache') as $table) {
        $run('contract_' . $table, static function() use($db,$table) {
            $status = array();
            return erLhcoreClassUpdate::verifyKoshopExistingTable($db,$table,$status);
        });
    }
    foreach(array('lh_koshop_message_idempotency','lh_koshop_media_uploads') as $table){
        $run('request_token_collation_'.$table,static function()use($db,$table){
            $status=erLhcoreClassUpdate::koshopRequestIdCollationMigration($db,$table);
            return $status['error']===false;
        });
    }
    $requiredIndexes = array(
        'lh_msg' => array(
            'chat_user_id_id' => array('columns'=>array('chat_id','user_id','id'),'unique'=>false,'sql'=>'')
        ),
        'lh_koshop_message_idempotency' => array(
            'chat_action_request'=>array('columns'=>array('chat_id','action','request_id'),'unique'=>true,'sql'=>''),
            'created_at'=>array('columns'=>array('created_at'),'unique'=>false,'sql'=>''),
            'message_id'=>array('columns'=>array('message_id'),'unique'=>false,'sql'=>'')
        ),
        'lh_koshop_media_uploads' => array(
            'upload_id'=>array('columns'=>array('upload_id'),'unique'=>true,'sql'=>''),
            'state_created'=>array('columns'=>array('state','created_at'),'unique'=>false,'sql'=>''),
            'state_updated'=>array('columns'=>array('state','updated_at','id'),'unique'=>false,'sql'=>''),
            'chat_request'=>array('columns'=>array('chat_id','request_id'),'unique'=>false,'sql'=>'')
        )
    );
    foreach ($requiredIndexes as $table=>$spec) {
        $run('indexes_' . $table, static function() use($query,$table,$spec) {
            $actual = $query('SHOW INDEX FROM `' . $table . '`')->fetchAll(PDO::FETCH_ASSOC);
            $result = erLhcoreClassUpdate::reconcileIndexDefinitions($actual,$spec);
            return empty($result['missing']) && empty($result['conflicts']);
        });
    }
    $run('db_version_marker', static function() use($query) {
        $rows = $query("SELECT value FROM lh_chat_config WHERE identifier = 'version_updates' LIMIT 2")->fetchAll(PDO::FETCH_COLUMN);
        return count($rows) === 1 && (string)$rows[0] === (string)erLhcoreClassUpdate::DB_VERSION;
    });
    $run('unread_cache_singleton', static function() use($query) {
        // No customer records are fetched; only the internal singleton metadata.
        $rows = $query('SELECT id,unread_count,refreshed_at,refresh_count,generation FROM lh_koshop_unread_cache LIMIT 2')->fetchAll(PDO::FETCH_ASSOC);
        if (count($rows)!==1 || !is_array($rows[0])) return false;
        $rows[0]=array_change_key_case($rows[0],CASE_LOWER);
        if ((string)($rows[0]['id']??'')!=='1') return false;
        foreach (array('unread_count','refreshed_at','refresh_count','generation') as $field) {
            $value=$rows[0][$field]??null;
            if ((!is_string($value)&&!is_int($value))||preg_match('/^(0|[1-9][0-9]*)$/D',(string)$value)!==1) return false;
        }
        return true;
    });
    // Optional ephemeral comparison key: an operator can compare the two
    // bootstrapped runtime connections without publishing host/database names.
    $fingerprint = null;
    $run('database_selected', static function() use($query,$comparisonKey,&$fingerprint) {
        $identity = $query('SELECT DATABASE() AS dbname, @@hostname AS dbhost, @@port AS dbport')->fetch(PDO::FETCH_ASSOC);
        $identity=is_array($identity)?array_change_key_case($identity,CASE_LOWER):array();
        if (!is_string($identity['dbname']??null) || $identity['dbname']==='' ||
            !is_string($identity['dbhost']??null) || $identity['dbhost']==='' ||
            preg_match('/^[0-9]+$/D',(string)($identity['dbport']??''))!==1) return false;
        // Invalid metadata encoding must not hash an empty/false value and
        // make two unreadable connection identities look equal.
        $encoded=json_encode(array($identity['dbname'],$identity['dbhost'],(string)$identity['dbport']),JSON_THROW_ON_ERROR);
        if (!is_string($encoded)) return false;
        if (is_string($comparisonKey)&&strlen($comparisonKey)>=32) {
            $fingerprint=hash_hmac('sha256',$encoded,$comparisonKey);
        }
        return true;
    });
    return array(
        'schema'=>'koshop-lhc-release-evidence-v1',
        'expectedDbVersion'=>erLhcoreClassUpdate::DB_VERSION,
        'passed'=>!in_array(false,$checks,true),
        'checks'=>$checks,
        'connectionComparisonFingerprint'=>$fingerprint,
        'limitations'=>array('Runtime parity requires comparing separately executed checks with the same private comparison key.',
            'Admin updater must independently report no pending required queries or conflicts.',
            'No backup, restore, media path, real send, HTTP polling, deployment or release gate is certified by this metadata check.')
    );
}

if (PHP_SAPI === 'cli' && isset($_SERVER['SCRIPT_FILENAME']) && realpath($_SERVER['SCRIPT_FILENAME']) === __FILE__) {
    fwrite(STDERR, "Include this read-only helper from an authorized LHC runtime with its existing DB connection. See docs/deploy/LHC_SCHEMA_ACCEPTANCE.md.\n");
    exit(2);
}
