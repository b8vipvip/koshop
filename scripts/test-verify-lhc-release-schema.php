<?php
require_once __DIR__ . '/verify-lhc-release-schema.php';
function checkSchemaEvidence($condition,$message){if(!$condition)throw new RuntimeException($message);}
// The manual media cleanup guide is a production gate, not historical notes.
$guide=file_get_contents(__DIR__.'/../docs/deploy/MEDIA_UPLOAD_RECONCILIATION.md');
$actual=(string)erLhcoreClassUpdate::DB_VERSION;
checkSchemaEvidence(preg_match('/current schema reconciler is DB_VERSION ([0-9]+)/',$guide,$version)===1&&$version[1]===$actual,
    'Media deployment guide must match the actual updater DB_VERSION.');
checkSchemaEvidence(preg_match('/current updater is DB_VERSION ([0-9]+)/',$guide,$version)===1&&$version[1]===$actual,
    'Media guide migration instructions must match the updater.');
checkSchemaEvidence(strpos($guide,'version_updates` value is `'.$actual.'`')!==false,
    'Media acceptance marker must match actual DB_VERSION.');
checkSchemaEvidence(strpos($guide,"SHOW FULL COLUMNS FROM lh_koshop_message_idempotency LIKE 'request_id'")!==false&&
    strpos($guide,"SHOW FULL COLUMNS FROM lh_koshop_media_uploads LIKE 'request_id'")!==false&&strpos($guide,'utf8mb4_bin')!==false,
    'Production media guide must verify both exact request-token collations.');

class EvidenceFakeStatement{
    private $rows;
    public function __construct($rows){$this->rows=$rows;}
    public function fetch($mode){return $this->rows[0]??false;}
    public function fetchAll($mode){return $mode===PDO::FETCH_COLUMN?array_map(static fn($row)=>reset($row),$this->rows):$this->rows;}
}
class EvidenceFixtureDb{
    public $queries=array(),$badIndex=false,$badEngine=false,$badVersion=false,$missingSeed=false,$badCollation=false,$missingNativeColumn=false,$missingPresenceColumn=false,$invalidIdentity=false;
    public function query($sql){
        $this->queries[]=$sql;
        if(strpos($sql,'SHOW TABLE STATUS')===0){
            return new EvidenceFakeStatement(array(array('Engine'=>$this->badEngine&&strpos($sql,"'lh_chat'")!==false?'MyISAM':'InnoDB')));
        }
        if(preg_match('/^SHOW COLUMNS FROM `([^\x60]+)`$/',$sql,$match)){
            $rows=array();
            $native=array(
        'lh_chat'=>array('id','nick','status','user_id','dep_id','hash','time','user_status','last_msg_id','last_op_msg_time','support_informed','chat_variables','has_unread_messages','has_unread_op_messages','cls_us','device_type','uagent','lsync','status_sub'),
        'lh_msg'=>array('id','chat_id','user_id','time','msg','meta_msg','name_support','del_st'),
        'lh_chat_config'=>array('identifier','value','type','hidden','explain'),
        'lh_users'=>array('id','username','disabled','all_departments','cache_version','chat_nickname'),
        'lh_userdep'=>array('id','user_id','dep_id','ro')
    );
            if(isset($native[$match[1]])){
                foreach($native[$match[1]] as $field){
                    if($this->missingNativeColumn&&$match[1]==='lh_userdep'&&$field==='ro')continue;
                    if($this->missingNativeColumn&&$match[1]==='lh_chat'&&$field==='hash')continue;
                    if($this->missingPresenceColumn&&$match[1]==='lh_chat'&&$field==='lsync')continue;
                    $rows[]=array('Field'=>$field);
                }
                return new EvidenceFakeStatement($rows);
            }
            foreach(erLhcoreClassUpdate::koshopTableColumnContract($match[1]) as $name=>$spec)$rows[]=array(
                'Field'=>$name,'Type'=>$spec[0],'Null'=>$spec[1]?'YES':'NO','Extra'=>!empty($spec[2])?'auto_increment':'','Default'=>!empty($spec[3])?'0':null);
            return new EvidenceFakeStatement($rows);
        }
        if(preg_match('/^SHOW FULL COLUMNS FROM `([^\x60]+)`$/',$sql,$match)){
            return new EvidenceFakeStatement(array(array('Field'=>'request_id','Type'=>'varchar(128)','Null'=>'NO','Extra'=>'','Collation'=>$this->badCollation?'utf8mb4_unicode_ci':'utf8mb4_bin')));
        }
        if(preg_match('/^SHOW INDEX FROM `([^\x60]+)`$/',$sql,$match)){
            $indexes=array('PRIMARY'=>array('id'));
            if($match[1]==='lh_msg')$indexes['chat_user_id_id']= $this->badIndex?array('id','chat_id','user_id'):array('chat_id','user_id','id');
            if($match[1]==='lh_koshop_message_idempotency')$indexes+=array('chat_action_request'=>array('chat_id','action','request_id'),'created_at'=>array('created_at'),'message_id'=>array('message_id'));
            if($match[1]==='lh_koshop_media_uploads')$indexes+=array('upload_id'=>array('upload_id'),'state_created'=>array('state','created_at'),'state_updated'=>array('state','updated_at','id'),'chat_request'=>array('chat_id','request_id'));
            $rows=array();
            foreach($indexes as $name=>$cols)foreach($cols as $i=>$col)$rows[]=array('Key_name'=>$name,'Seq_in_index'=>$i+1,'Column_name'=>$col,
                'Non_unique'=>in_array($name,array('PRIMARY','chat_action_request','upload_id'),true)?0:1,'Index_type'=>'BTREE','Sub_part'=>null);
            return new EvidenceFakeStatement($rows);
        }
        if(strpos($sql,'SELECT value FROM lh_chat_config')===0)return new EvidenceFakeStatement(array(array('value'=>$this->badVersion?'357':'359')));
        if(strpos($sql,'SELECT id,unread_count,')===0)return new EvidenceFakeStatement($this->missingSeed?array():array(array('id'=>1,'unread_count'=>0,'refreshed_at'=>0,'refresh_count'=>0,'generation'=>0)));
        if(strpos($sql,'SELECT DATABASE()')===0)return new EvidenceFakeStatement(array(array('dbname'=>$this->invalidIdentity?"private-fixture-\xff":'private-fixture-db','dbhost'=>'private-fixture-host','dbport'=>3306)));
        throw new RuntimeException('unexpected query');
    }
}
$db=new EvidenceFixtureDb();
$key=str_repeat('a',32);$report=koshopVerifyLhcReleaseSchema($db,$key);
checkSchemaEvidence($report['passed']===true,'Healthy explicit schema metadata must pass.');
checkSchemaEvidence(strlen($report['connectionComparisonFingerprint'])===64,'Private keyed connection comparison must be present.');
checkSchemaEvidence(koshopVerifyLhcReleaseSchema($db,$key)['connectionComparisonFingerprint']===$report['connectionComparisonFingerprint'],'Same connection and key must compare equally.');
checkSchemaEvidence(koshopVerifyLhcReleaseSchema($db,str_repeat('b',32))['connectionComparisonFingerprint']!==$report['connectionComparisonFingerprint'],'Different comparison keys must not imply parity.');
checkSchemaEvidence(koshopVerifyLhcReleaseSchema($db)['connectionComparisonFingerprint']===null,'No fingerprint without private comparison key.');
checkSchemaEvidence(strpos(json_encode($report),'private-fixture')===false,'Report must not disclose database identity.');
$db->invalidIdentity=true;
$badIdentity=koshopVerifyLhcReleaseSchema($db,$key);
checkSchemaEvidence(!$badIdentity['passed']&&!$badIdentity['checks']['database_selected']&&$badIdentity['connectionComparisonFingerprint']===null,'Unencodable identity must not establish a matching database fingerprint.');
$db->invalidIdentity=false;
$db->missingPresenceColumn=true;
$presenceMissing=koshopVerifyLhcReleaseSchema($db,$key);
checkSchemaEvidence(!$presenceMissing['passed']&&!$presenceMissing['checks']['native_columns_lh_chat'],'Missing native presence source column must block readiness.');
$db->missingPresenceColumn=false;
$db->missingNativeColumn=true;
$nativeMissing=koshopVerifyLhcReleaseSchema($db);
checkSchemaEvidence(!$nativeMissing['passed']&&!$nativeMissing['checks']['native_columns_lh_chat']&&!$nativeMissing['checks']['native_columns_lh_userdep'],'Missing native columns alone must block readiness.');
$db->missingNativeColumn=false;
$db->badIndex=true;$db->badEngine=true;$db->badVersion=true;$db->missingSeed=true;$db->badCollation=true;$db->missingNativeColumn=true;
$bad=koshopVerifyLhcReleaseSchema($db);
checkSchemaEvidence(!$bad['passed']&&!$bad['checks']['indexes_lh_msg']&&!$bad['checks']['engine_lh_chat']&&!$bad['checks']['native_columns_lh_chat']&&!$bad['checks']['native_columns_lh_userdep']&&!$bad['checks']['db_version_marker']&&!$bad['checks']['unread_cache_singleton']&&!$bad['checks']['request_token_collation_lh_koshop_message_idempotency']&&!$bad['checks']['request_token_collation_lh_koshop_media_uploads'],'Missing or conflicting evidence must fail closed.');
checkSchemaEvidence(!array_filter($db->queries,static fn($sql)=>strpos($sql,'SELECT ')!==0&&strpos($sql,'SHOW ')!==0),'Checker must contain only metadata or fixed readonly SELECT operations.');
echo "PASS read-only and redacted LHC schema evidence fixture.\n";

if(getenv('KOSHOP_TEST_SCHEMA_MYSQL')==='1'&&getenv('GITHUB_ACTIONS')==='true'){
    // Only GitHub's disposable MariaDB service; never an operator database.
    $db=new PDO('mysql:host=127.0.0.1;port=3306;charset=utf8mb4','root','root',array(PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION));
    $name='koshop_schema_fixture_'.bin2hex(random_bytes(6));
    $db->exec('CREATE DATABASE `'.$name.'`');
    try{
        $db->exec('USE `'.$name.'`');
        $db->exec('CREATE TABLE lh_chat(id BIGINT UNSIGNED PRIMARY KEY,nick VARCHAR(100),status INT,user_id INT,dep_id INT,hash VARCHAR(40),time INT,user_status INT,last_msg_id BIGINT,last_op_msg_time INT,support_informed INT,chat_variables TEXT,has_unread_messages INT,has_unread_op_messages INT,cls_us INT,device_type INT,uagent TEXT,lsync INT,status_sub INT) ENGINE=InnoDB');
        $db->exec('CREATE TABLE lh_msg(id BIGINT UNSIGNED PRIMARY KEY,chat_id BIGINT UNSIGNED,user_id INT,time INT,msg LONGTEXT,meta_msg LONGTEXT,name_support VARCHAR(100),del_st TINYINT,KEY chat_user_id_id(chat_id,user_id,id)) ENGINE=InnoDB');
        $db->exec('CREATE TABLE lh_chat_config(identifier VARCHAR(64),value VARCHAR(64),`type` INT,hidden INT,`explain` VARCHAR(250)) ENGINE=InnoDB');
        $db->exec("INSERT INTO lh_chat_config(identifier,value) VALUES ('version_updates','359')");
        $db->exec('CREATE TABLE lh_users(id INT PRIMARY KEY,username VARCHAR(80),disabled TINYINT,all_departments TINYINT,cache_version INT,chat_nickname VARCHAR(100)) ENGINE=InnoDB');
        $db->exec('CREATE TABLE lh_userdep(id INT PRIMARY KEY,user_id INT,dep_id INT,ro TINYINT) ENGINE=InnoDB');
        $db->exec('CREATE TABLE lh_koshop_message_idempotency(id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,chat_id BIGINT UNSIGNED NOT NULL,action VARCHAR(16) NOT NULL,request_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,payload_hash CHAR(64) NOT NULL,message_id BIGINT UNSIGNED NOT NULL DEFAULT 0,response_json LONGTEXT DEFAULT NULL,created_at BIGINT UNSIGNED NOT NULL,updated_at BIGINT UNSIGNED NOT NULL,PRIMARY KEY(id),UNIQUE KEY chat_action_request(chat_id,action,request_id),KEY created_at(created_at),KEY message_id(message_id)) ENGINE=InnoDB');
        $db->exec('CREATE TABLE lh_koshop_media_uploads(id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,upload_id CHAR(32) NOT NULL,chat_id BIGINT UNSIGNED NOT NULL,request_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,file_name VARCHAR(255) NOT NULL,thumbnail_name VARCHAR(255) DEFAULT NULL,state TINYINT UNSIGNED NOT NULL DEFAULT 0,created_at BIGINT UNSIGNED NOT NULL,updated_at BIGINT UNSIGNED NOT NULL,PRIMARY KEY(id),UNIQUE KEY upload_id(upload_id),KEY state_created(state,created_at),KEY state_updated(state,updated_at,id),KEY chat_request(chat_id,request_id)) ENGINE=InnoDB');
        $db->exec('CREATE TABLE lh_koshop_unread_cache(id TINYINT UNSIGNED NOT NULL,unread_count BIGINT UNSIGNED NOT NULL DEFAULT 0,refreshed_at BIGINT UNSIGNED NOT NULL DEFAULT 0,refresh_count BIGINT UNSIGNED NOT NULL DEFAULT 0,generation BIGINT UNSIGNED NOT NULL DEFAULT 0,PRIMARY KEY(id)) ENGINE=InnoDB');
        $db->exec('INSERT INTO lh_koshop_unread_cache(id) VALUES(1)');
        // An actual legacy case-insensitive schema must fail release evidence
        // until both request-token columns are updated. Preserve legacy row.
        $legacy=koshopVerifyLhcReleaseSchema($db,$key);
        checkSchemaEvidence(!$legacy['passed']&&!$legacy['checks']['request_token_collation_lh_koshop_message_idempotency']&&!$legacy['checks']['request_token_collation_lh_koshop_media_uploads'],'Legacy collation must fail even if version marker says ready');
        $db->exec("INSERT INTO lh_koshop_message_idempotency(chat_id,action,request_id,payload_hash,created_at,updated_at) VALUES(1,'text','Case-fixture-request-01',REPEAT('a',64),1,1)");
        $db->exec("INSERT INTO lh_koshop_media_uploads(upload_id,chat_id,request_id,file_name,created_at,updated_at) VALUES(REPEAT('a',32),1,'Case-fixture-request-01','fixture.png',1,1)");
        foreach(array('lh_koshop_message_idempotency','lh_koshop_media_uploads') as $table){
            $pending=erLhcoreClassUpdate::koshopRequestIdCollationMigration($db,$table);
            checkSchemaEvidence($pending['error']&&count($pending['queries'])===1,'Same-charset collation migration is explicit');
            $db->exec($pending['queries'][0]);
            checkSchemaEvidence(!erLhcoreClassUpdate::koshopRequestIdCollationMigration($db,$table)['error'],'Migrated collation passes');
            checkSchemaEvidence((int)$db->query("SELECT COUNT(*) FROM `".$table."` WHERE request_id='Case-fixture-request-01'")->fetchColumn()===1,'Legacy exact token preserved');
            checkSchemaEvidence((int)$db->query("SELECT COUNT(*) FROM `".$table."` WHERE request_id='case-fixture-request-01'")->fetchColumn()===0,'Alias cannot match legacy token');
        }
        $db->exec("INSERT INTO lh_koshop_message_idempotency(chat_id,action,request_id,payload_hash,created_at,updated_at) VALUES(1,'text','case-fixture-request-01',REPEAT('a',64),1,1)");
        checkSchemaEvidence((int)$db->query('SELECT COUNT(*) FROM lh_koshop_message_idempotency')->fetchColumn()===2,'Binary collation permits two intentionally distinct request IDs');
        $fixture=koshopVerifyLhcReleaseSchema($db,$key);
        checkSchemaEvidence($fixture['passed']===true,'Actual ephemeral MariaDB correct schema must pass: '.json_encode($fixture['checks']));
        checkSchemaEvidence(strpos(json_encode($fixture),$name)===false,'Actual database name not printed.');
        $db->exec('ALTER TABLE lh_chat DROP COLUMN lsync');
        $presenceMissing=koshopVerifyLhcReleaseSchema($db,$key);
        checkSchemaEvidence(!$presenceMissing['passed']&&!$presenceMissing['checks']['native_columns_lh_chat'],'Actual MariaDB missing presence column must block readiness.');
        $db->exec('ALTER TABLE lh_chat ADD COLUMN lsync INT');
        checkSchemaEvidence(koshopVerifyLhcReleaseSchema($db,$key)['passed'],'Restoring actual native presence column recovers readiness');
        $db->exec('ALTER TABLE lh_chat DROP COLUMN hash');
        $db->exec('ALTER TABLE lh_userdep DROP COLUMN ro');
        $nativeMissing=koshopVerifyLhcReleaseSchema($db);
        checkSchemaEvidence(!$nativeMissing['passed']&&!$nativeMissing['checks']['native_columns_lh_chat']&&!$nativeMissing['checks']['native_columns_lh_userdep'],'Actual MariaDB missing native columns alone must block readiness.');
        echo "PASS actual ephemeral MariaDB missing native column detection.\n";
        $db->exec('ALTER TABLE lh_msg DROP INDEX chat_user_id_id,ADD INDEX chat_user_id_id(id,chat_id,user_id)');
        $db->exec('ALTER TABLE lh_chat ENGINE=MyISAM');
        $db->exec("UPDATE lh_chat_config SET value='357' WHERE identifier='version_updates'");
        $db->exec('DELETE FROM lh_koshop_unread_cache WHERE id=1');
        $bad=koshopVerifyLhcReleaseSchema($db);
        checkSchemaEvidence(!$bad['passed']&&!$bad['checks']['indexes_lh_msg']&&!$bad['checks']['engine_lh_chat']&&!$bad['checks']['db_version_marker']&&!$bad['checks']['unread_cache_singleton'],'Actual malformed ephemeral MariaDB schema must fail closed.');
        echo "PASS actual ephemeral MariaDB schema readiness and conflict evidence.\n";
    }finally{$db->exec('DROP DATABASE `'.$name.'`');}
}
