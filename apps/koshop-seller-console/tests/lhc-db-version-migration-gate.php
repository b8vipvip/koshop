<?php
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php';

class KoshopMigrationFakeDb {
    public array $queries = array();
    public array $failOn = array();

    public function query($sql) {
        $this->queries[] = $sql;
        if (in_array($sql, $this->failOn, true)) {
            throw new RuntimeException('simulated migration failure: ' . $sql);
        }
        return true;
    }
}

function assertMigrationGate($condition, $message) {
    if (!$condition) {
        fwrite(STDERR, $message . PHP_EOL);
        exit(1);
    }
}

$marker = "UPDATE `lh_chat_config` SET value = '359' WHERE `identifier` = 'version_updates' LIMIT 1;";
$migrations = array(
    'lh_koshop_media_uploads' => array('error' => true, 'queries' => array('CREATE TABLE migration_table')),
    'update_queries' => array('error' => true, 'queries' => array('ALTER TABLE migration_table ADD COLUMN x INT', $marker)),
);

$db = new KoshopMigrationFakeDb();
$db->failOn = array('CREATE TABLE migration_table');
$errors = erLhcoreClassUpdate::executeUpdateQueries($migrations, $db);
assertMigrationGate(count($errors) === 2, 'A failed migration must be reported and the version marker skip must be reported.');
assertMigrationGate(!in_array($marker, $db->queries, true), 'The DB version marker must not execute after a migration failure.');
assertMigrationGate(in_array('ALTER TABLE migration_table ADD COLUMN x INT', $db->queries, true), 'Independent migration queries should still be attempted.');

$retryDb = new KoshopMigrationFakeDb();
$retryErrors = erLhcoreClassUpdate::executeUpdateQueries($migrations, $retryDb);
assertMigrationGate($retryErrors === array(), 'A retry with successful queries should complete without errors.');
assertMigrationGate(in_array($marker, $retryDb->queries, true), 'The DB version marker should execute after all migrations succeed.');

$markerFailDb = new KoshopMigrationFakeDb();
$markerFailDb->failOn = array($marker);
$markerErrors = erLhcoreClassUpdate::executeUpdateQueries($migrations, $markerFailDb);
assertMigrationGate(count($markerErrors) === 1, 'A failed version marker must be reported.');
assertMigrationGate(in_array($marker, $markerFailDb->queries, true), 'The marker must be attempted after successful migration queries.');

// A schema conflict with no safe automatic ALTER must still block the DB version marker.
$conflictMigrations = array(
    'koshop_index_conflict' => array('error' => true, 'status' => 'chat_action_request uniqueness mismatch', 'queries' => array()),
    'update_queries' => array('error' => true, 'queries' => array($marker)),
);
$conflictDb = new KoshopMigrationFakeDb();
$conflictErrors = erLhcoreClassUpdate::executeUpdateQueries($conflictMigrations, $conflictDb);
assertMigrationGate(count($conflictErrors) === 2, 'An unresolved schema conflict must be reported and prevent version advancement.');
assertMigrationGate(!in_array($marker, $conflictDb->queries, true), 'DB version marker must not execute while an incompatible index remains.');

$indexSpecs = array(
    'chat_action_request' => array('columns' => array('chat_id', 'action', 'request_id'), 'unique' => true, 'sql' => 'ADD UNIQUE'),
    'state_updated' => array('columns' => array('state', 'updated_at', 'id'), 'unique' => false, 'sql' => 'ADD INDEX'),
);
$correctIndexRows = array(
    array('Key_name' => 'chat_action_request', 'Non_unique' => 0, 'Seq_in_index' => 1, 'Column_name' => 'chat_id', 'Sub_part' => null, 'Index_type' => 'BTREE'),
    array('Key_name' => 'chat_action_request', 'Non_unique' => 0, 'Seq_in_index' => 2, 'Column_name' => 'action', 'Sub_part' => null, 'Index_type' => 'BTREE'),
    array('Key_name' => 'chat_action_request', 'Non_unique' => 0, 'Seq_in_index' => 3, 'Column_name' => 'request_id', 'Sub_part' => null, 'Index_type' => 'BTREE'),
    array('Key_name' => 'state_updated', 'Non_unique' => 1, 'Seq_in_index' => 1, 'Column_name' => 'state', 'Sub_part' => null, 'Index_type' => 'BTREE'),
    array('Key_name' => 'state_updated', 'Non_unique' => 1, 'Seq_in_index' => 2, 'Column_name' => 'updated_at', 'Sub_part' => null, 'Index_type' => 'BTREE'),
    array('Key_name' => 'state_updated', 'Non_unique' => 1, 'Seq_in_index' => 3, 'Column_name' => 'id', 'Sub_part' => null, 'Index_type' => 'BTREE'),
);
$correctResult = erLhcoreClassUpdate::reconcileIndexDefinitions($correctIndexRows, $indexSpecs);
assertMigrationGate($correctResult === array('missing' => array(), 'conflicts' => array()), 'Correct index definitions must pass exact validation.');

$missingResult = erLhcoreClassUpdate::reconcileIndexDefinitions(array(), $indexSpecs);
assertMigrationGate(count($missingResult['missing']) === 2 && $missingResult['conflicts'] === array(), 'Missing indexes must be scheduled for creation.');

$nonUniqueRows = $correctIndexRows;
$nonUniqueRows[0]['Non_unique'] = 1;
$nonUniqueRows[1]['Non_unique'] = 1;
$nonUniqueRows[2]['Non_unique'] = 1;
$nonUniqueResult = erLhcoreClassUpdate::reconcileIndexDefinitions($nonUniqueRows, $indexSpecs);
assertMigrationGate(isset($nonUniqueResult['conflicts']['chat_action_request']) && !isset($nonUniqueResult['missing']['chat_action_request']), 'A non-unique same-name index must be a blocking conflict.');

$wrongColumnRows = $correctIndexRows;
$wrongColumnRows[0]['Column_name'] = 'action';
$wrongColumnResult = erLhcoreClassUpdate::reconcileIndexDefinitions($wrongColumnRows, $indexSpecs);
assertMigrationGate(isset($wrongColumnResult['conflicts']['chat_action_request']), 'Wrong indexed columns must be a blocking conflict.');

$wrongOrderRows = $correctIndexRows;
$wrongOrderRows[0]['Column_name'] = 'action';
$wrongOrderRows[1]['Column_name'] = 'chat_id';
$wrongOrderResult = erLhcoreClassUpdate::reconcileIndexDefinitions($wrongOrderRows, $indexSpecs);
assertMigrationGate(isset($wrongOrderResult['conflicts']['chat_action_request']), 'Wrong index column order must be a blocking conflict.');

echo "PASS LHC DB version marker only advances after successful migrations." . PHP_EOL;

$prefix=$correctIndexRows;$prefix[2]['Sub_part']=8;
$result=erLhcoreClassUpdate::reconcileIndexDefinitions($prefix,$indexSpecs);
assertMigrationGate(isset($result['conflicts']['chat_action_request'])&&!isset($result['missing']['chat_action_request']),'A same-name unique prefix index must be a blocking conflict, not a full idempotency key.');
$wrongType=$correctIndexRows;$wrongType[3]['Index_type']='HASH';
$result=erLhcoreClassUpdate::reconcileIndexDefinitions($wrongType,$indexSpecs);
assertMigrationGate(isset($result['conflicts']['state_updated']),'Incorrect index type cannot prove ordered cleanup readiness.');
$wrongSequence=$correctIndexRows;$wrongSequence[2]['Seq_in_index']=4;
$result=erLhcoreClassUpdate::reconcileIndexDefinitions($wrongSequence,$indexSpecs);
assertMigrationGate(isset($result['conflicts']['chat_action_request']),'Missing index sequence must not pass.');
$unknown=$correctIndexRows;unset($unknown[2]['Sub_part']);
assertMigrationGate(isset(erLhcoreClassUpdate::reconcileIndexDefinitions($unknown,$indexSpecs)['conflicts']['chat_action_request']),'Incomplete index metadata cannot prove full-column uniqueness.');
$lower=array_map(static fn($row)=>array_change_key_case($row,CASE_LOWER),$correctIndexRows);
assertMigrationGate(erLhcoreClassUpdate::reconcileIndexDefinitions($lower,$indexSpecs)===array('missing'=>array(),'conflicts'=>array()),'PDO lower-case SHOW INDEX metadata remains compatible.');
$early=array('update_queries'=>array('error'=>true,'queries'=>array($marker)),
    'later_conflict'=>array('error'=>true,'status'=>'Index requires manual repair','queries'=>array()));
$dbEarly=new KoshopMigrationFakeDb();$errors=erLhcoreClassUpdate::executeUpdateQueries($early,$dbEarly);
assertMigrationGate(count($errors)===2&&!in_array($marker,$dbEarly->queries,true),'A marker ordered before a later conflict must never execute.');
$early['later_conflict']=array('error'=>true,'queries'=>array('CREATE TABLE later_fixture'));
$dbEarly=new KoshopMigrationFakeDb();$errors=erLhcoreClassUpdate::executeUpdateQueries($early,$dbEarly);
assertMigrationGate($errors===array()&&$dbEarly->queries===array('CREATE TABLE later_fixture',$marker),'Successful marker must always be last.');
$duplicate=array('one'=>array('error'=>true,'queries'=>array($marker)), 'two'=>array('error'=>true,'queries'=>array($marker)));
$dbDuplicate=new KoshopMigrationFakeDb();$errors=erLhcoreClassUpdate::executeUpdateQueries($duplicate,$dbDuplicate);
assertMigrationGate(count($errors)===1&&$dbDuplicate->queries===array(),'Ambiguous multiple marker queries fail without advancement.');
if(getenv('KOSHOP_TEST_INDEX_MYSQL')==='1'){
    // GitHub's isolated ephemeral MariaDB fixture only. No deployed database.
    $db=new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',array(PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION));
    $db->exec('CREATE TEMPORARY TABLE koshop_index_prefix_fixture (chat_id BIGINT UNSIGNED NOT NULL, action VARCHAR(16) NOT NULL, request_id VARCHAR(128) NOT NULL, UNIQUE KEY chat_action_request(chat_id,action,request_id(8))) ENGINE=InnoDB');
    $rows=$db->query('SHOW INDEX FROM koshop_index_prefix_fixture')->fetchAll(PDO::FETCH_ASSOC);
    $spec=array('chat_action_request'=>$indexSpecs['chat_action_request']);
    assertMigrationGate(isset(erLhcoreClassUpdate::reconcileIndexDefinitions($rows,$spec)['conflicts']['chat_action_request']),'Real MariaDB SHOW INDEX prefix must block migration.');
    $db->exec('CREATE TEMPORARY TABLE koshop_index_full_fixture (chat_id BIGINT UNSIGNED NOT NULL, action VARCHAR(16) NOT NULL, request_id VARCHAR(128) NOT NULL, UNIQUE KEY chat_action_request(chat_id,action,request_id)) ENGINE=InnoDB');
    $rows=$db->query('SHOW INDEX FROM koshop_index_full_fixture')->fetchAll(PDO::FETCH_ASSOC);
    assertMigrationGate(erLhcoreClassUpdate::reconcileIndexDefinitions($rows,$spec)===array('missing'=>array(),'conflicts'=>array()),'Real MariaDB full-column key must pass.');
    echo "PASS actual MariaDB prefix vs full key metadata." . PHP_EOL;
}
echo "PASS complete index metadata and order-independent DB marker gate." . PHP_EOL;

$spec = erLhcoreClassUpdate::koshopTableColumnContract('lh_koshop_unread_cache');
$cols = array(array('Field'=>'id','Type'=>'tinyint(3) unsigned','Null'=>'NO','Extra'=>'','Default'=>null));
foreach (array('unread_count','refreshed_at','refresh_count','generation') as $field) {
    $cols[] = array('Field'=>$field,'Type'=>'bigint(20) unsigned','Null'=>'NO','Extra'=>'','Default'=>'0');
}
assertMigrationGate(erLhcoreClassUpdate::reconcileKoshopTableColumns($cols,$spec)===array(),'MariaDB full-width column metadata must pass.');
$mysql=array_map(static function($row){$row['Type']=preg_replace('/\\(\\d+\\)/','',$row['Type']);return array_change_key_case($row,CASE_LOWER);},$cols);
assertMigrationGate(erLhcoreClassUpdate::reconcileKoshopTableColumns($mysql,$spec)===array(),'MySQL integer metadata without display widths must pass.');
$missing=$cols;array_pop($missing);
assertMigrationGate(isset(erLhcoreClassUpdate::reconcileKoshopTableColumns($missing,$spec)['generation']),'Missing generation field must block readiness.');
$wrong=$cols;$wrong[1]['Type']='bigint(20)';$wrong[2]['Null']='YES';$wrong[3]['Default']='9';
assertMigrationGate(count(erLhcoreClassUpdate::reconcileKoshopTableColumns($wrong,$spec))===3,'Signed, nullable or wrong-default cache columns must block readiness.');
class KoshopContractFixtureDb {
    public $engine='InnoDB'; public $columns; public $queries=array();
    public function query($sql){$this->queries[]=$sql;if(strpos($sql,'SHOW TABLE STATUS')===0)$rows=array(array('Engine'=>$this->engine));
       elseif(strpos($sql,'SHOW COLUMNS')===0)$rows=$this->columns;
       else $rows=array(array('Key_name'=>'PRIMARY','Seq_in_index'=>1,'Column_name'=>'id','Non_unique'=>0,'Sub_part'=>null,'Index_type'=>'BTREE'));
       return new class($rows){private $rows;public function __construct($rows){$this->rows=$rows;}public function fetch($mode){return $this->rows[0]??false;}public function fetchAll($mode){return $this->rows;}};
    }
}
$fixture=new KoshopContractFixtureDb();$fixture->columns=$cols;$status=array();
assertMigrationGate(erLhcoreClassUpdate::verifyKoshopExistingTable($fixture,'lh_koshop_unread_cache',$status)&&$status===array(),'Valid existing InnoDB cache contract must pass.');
$fixture->engine='MyISAM';$status=array('lh_koshop_unread_cache'=>array('error'=>true,'queries'=>array('ALTER TABLE fixture')));
assertMigrationGate(!erLhcoreClassUpdate::verifyKoshopExistingTable($fixture,'lh_koshop_unread_cache',$status)&&$status['koshop_table_contract_conflicts_lh_koshop_unread_cache']['queries']===array()&&!isset($status['lh_koshop_unread_cache']),'Nontransactional table must block and suppress even generic queued automatic repair.');
assertMigrationGate(count(array_filter($fixture->queries,static fn($sql)=>strpos($sql,'SHOW ')!==0))===0,'Metadata gate must issue only read-only SHOW queries.');
if(getenv('KOSHOP_TEST_INDEX_MYSQL')==='1'){
    $db->exec('CREATE TEMPORARY TABLE koshop_cache_columns_fixture (id TINYINT UNSIGNED NOT NULL, unread_count BIGINT UNSIGNED NOT NULL DEFAULT 0, refreshed_at BIGINT UNSIGNED NOT NULL DEFAULT 0, refresh_count BIGINT UNSIGNED NOT NULL DEFAULT 0, generation BIGINT UNSIGNED NOT NULL DEFAULT 0, PRIMARY KEY(id)) ENGINE=InnoDB');
    $actual=$db->query('SHOW COLUMNS FROM koshop_cache_columns_fixture')->fetchAll(PDO::FETCH_ASSOC);
    assertMigrationGate(erLhcoreClassUpdate::reconcileKoshopTableColumns($actual,$spec)===array(),'Actual MariaDB cache column contract must pass.');
    $db->exec('CREATE TEMPORARY TABLE koshop_ledger_columns_fixture (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,chat_id BIGINT UNSIGNED NOT NULL,action VARCHAR(16) NOT NULL,request_id VARCHAR(128) NOT NULL,payload_hash CHAR(64) NOT NULL,message_id BIGINT UNSIGNED NOT NULL DEFAULT 0,response_json LONGTEXT DEFAULT NULL,created_at BIGINT UNSIGNED NOT NULL,updated_at BIGINT UNSIGNED NOT NULL,PRIMARY KEY(id)) ENGINE=InnoDB');
    $ledger=$db->query('SHOW COLUMNS FROM koshop_ledger_columns_fixture')->fetchAll(PDO::FETCH_ASSOC);
    assertMigrationGate(erLhcoreClassUpdate::reconcileKoshopTableColumns($ledger,erLhcoreClassUpdate::koshopTableColumnContract('lh_koshop_message_idempotency'))===array(),'Actual MariaDB ledger column contract must pass.');
    $db->exec('CREATE TEMPORARY TABLE koshop_media_columns_fixture (id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,upload_id CHAR(32) NOT NULL,chat_id BIGINT UNSIGNED NOT NULL,request_id VARCHAR(128) NOT NULL,file_name VARCHAR(255) NOT NULL,thumbnail_name VARCHAR(255) DEFAULT NULL,state TINYINT UNSIGNED NOT NULL DEFAULT 0,created_at BIGINT UNSIGNED NOT NULL,updated_at BIGINT UNSIGNED NOT NULL,PRIMARY KEY(id)) ENGINE=InnoDB');
    $media=$db->query('SHOW COLUMNS FROM koshop_media_columns_fixture')->fetchAll(PDO::FETCH_ASSOC);
    assertMigrationGate(erLhcoreClassUpdate::reconcileKoshopTableColumns($media,erLhcoreClassUpdate::koshopTableColumnContract('lh_koshop_media_uploads'))===array(),'Actual MariaDB media column contract must pass.');
    echo "PASS actual MariaDB cache, ledger and media column metadata." . PHP_EOL;
}
echo "PASS existing KoShop table column, engine and primary key guard." . PHP_EOL;

class RequestCollationFixtureDb {
    public $rows=array(),$queries=array();
    public function query($sql){$this->queries[]=$sql;return new class($this->rows){private $rows;public function __construct($rows){$this->rows=$rows;}public function fetchAll($mode){return $this->rows;}};}
}
$collationFixture=new RequestCollationFixtureDb();
$validColumn=['Field'=>'request_id','Type'=>'varchar(128)','Null'=>'NO','Extra'=>'','Collation'=>'utf8mb4_unicode_ci'];
$collationFixture->rows=[$validColumn];
foreach(['lh_koshop_message_idempotency','lh_koshop_media_uploads'] as $table){
    $pending=erLhcoreClassUpdate::koshopRequestIdCollationMigration($collationFixture,$table);
    assertMigrationGate($pending['error']&&count($pending['queries'])===1&&strpos($pending['queries'][0],'COLLATE utf8mb4_bin')!==false,'Old same-charset collation must queue explicit migration');
}
foreach([[],[$validColumn,$validColumn],[array_replace($validColumn,['Collation'=>'latin1_swedish_ci'])],[array_replace($validColumn,['Type'=>'text'])],[array_replace($validColumn,['Default'=>'custom'])],[array_replace($validColumn,['Comment'=>'operator-owned'])]] as $invalid){
    $collationFixture->rows=$invalid;
    $conflict=erLhcoreClassUpdate::koshopRequestIdCollationMigration($collationFixture,'lh_koshop_message_idempotency');
    assertMigrationGate($conflict['error']&&$conflict['queries']===[],'Ambiguous or incompatible column requires manual review, not conversion');
}
$collationFixture->rows=[array_replace($validColumn,['Collation'=>'utf8mb4_bin'])];
assertMigrationGate(!erLhcoreClassUpdate::koshopRequestIdCollationMigration($collationFixture,'lh_koshop_message_idempotency')['error'],'Exact collation needs no query');
assertMigrationGate(erLhcoreClassUpdate::DB_VERSION===359,'Exact-token schema contract requires DB359');
echo "PASS exact request-token collation migration metadata guard.\n";
