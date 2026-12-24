<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/conversation-flags.php';

function checkFlag(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$starred = koshopConversationFlagUpdate(array(), 'star', array('value' => true));
checkFlag($starred['value'] === true && $starred['variables']['koshop_starred'] === 1, 'Star action must persist enabled state.');
$unstarred = koshopConversationFlagUpdate($starred['variables'], 'star', array('value' => false));
checkFlag($unstarred['value'] === false && $unstarred['variables']['koshop_starred'] === 0, 'Star action must persist disabled state.');
$pinned = koshopConversationFlagUpdate($unstarred['variables'], 'pin');
checkFlag($pinned['value'] === true && $pinned['variables']['koshop_pinned'] === 1, 'Pin action without an explicit value must toggle the current state.');
checkFlag(!isset($pinned['variables']['koshop_starred']) || $pinned['variables']['koshop_starred'] === 0, 'Pinning must not alter the star flag.');

echo "PASS conversation flags: star and pin state persist independently.\\n";


class CapturedFlagResponse extends RuntimeException {
    public function __construct(public array $payload, public int $status) { parent::__construct('captured flag'); }
}
class FlagFixtureDb extends PDO {
    public bool $interleave = false;
    public function prepare(string $query, array $options = []): PDOStatement|false {
        if ($this->interleave && str_starts_with($query, 'UPDATE lh_chat SET chat_variables')) {
            $this->interleave = false;
            $state = json_decode($this->query('SELECT chat_variables FROM lh_chat WHERE id=7')->fetchColumn(), true);
            $state['koshop_seller_read_message_id'] = 91;
            $state['case_label'] = 'keep';
            $update = parent::prepare('UPDATE lh_chat SET chat_variables=? WHERE id=7');
            $update->execute([json_encode($state)]);
        }
        return parent::prepare($query,$options);
    }
}
class ezcDbInstance {
    public static PDO $db;
    public static function get(): PDO { return self::$db; }
}
function out($payload, $status=200) { throw new CapturedFlagResponse($payload,(int)$status); }
function koshopChatVariables($c) { return json_decode((string)$c->chat_variables,true) ?: []; }
function koshopSaveChatVariables($c,$v) {
    $c->chat_variables = json_encode($v);
    $write=ezcDbInstance::get()->prepare('UPDATE lh_chat SET chat_variables=? WHERE id=?');
    $write->execute([$c->chat_variables,$c->id]);
}
$apiSource=file_get_contents(dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$helperStart=strpos($apiSource,'class KoshopIdempotencyException');
$helperEnd=strpos($apiSource,'function koshopExecuteIdempotentSellerReply(',$helperStart);
eval(substr($apiSource,$helperStart,$helperEnd-$helperStart));
function koshopOperatorCanReadChat($chat,$operatorId){return (int)$chat->user_id===(int)$operatorId;}
function koshopOperatorCanWriteChat($chat,$operatorId){return koshopOperatorCanReadChat($chat,$operatorId)&&(int)$chat->status!==2;}
class FlagFixtureChat {
    public int $id=7;
    public string $chat_variables;
    public int $user_id=7;
    public function __construct($raw){$this->chat_variables=$raw;}
    public function setState(array $row){$this->chat_variables=(string)$row['chat_variables'];$this->user_id=(int)$row['user_id'];}
}
$branchStart=strpos($apiSource,"if (\$action === 'star' || \$action === 'pin') {");
$branchEnd=strpos($apiSource,"\n\n} catch",$branchStart);
checkFlag($branchStart!==false&&$branchEnd!==false,'Could not locate seller flag endpoint.');
$flagBranch=str_replace("'php://input'", '$GLOBALS["flagInputPath"]', substr($apiSource,$branchStart,$branchEnd-$branchStart));
$GLOBALS['flagInputPath']=tempnam(sys_get_temp_dir(),'koshop-flag-');
function runFlagEndpoint($flagBranch,$action,$c,$payload,$raw=false){
    $_SERVER['REQUEST_METHOD']='POST';
    $operatorId=7;
    file_put_contents($GLOBALS['flagInputPath'],$raw ? $payload : json_encode((object)$payload));
    try { eval($flagBranch); } catch(CapturedFlagResponse $r) { return $r->payload+['httpStatus'=>$r->status]; }
    throw new RuntimeException('Expected flag endpoint response');
}
function runConcurrentFlagStorageFixture(FlagFixtureDb $db,$flagBranch){
    ezcDbInstance::$db=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $db->exec($driver==='mysql'?'CREATE TEMPORARY TABLE lh_chat (id INTEGER PRIMARY KEY, chat_variables LONGTEXT,user_id INTEGER,dep_id INTEGER,status INTEGER) ENGINE=InnoDB':'CREATE TABLE lh_chat (id INTEGER PRIMARY KEY, chat_variables TEXT,user_id INTEGER,dep_id INTEGER,status INTEGER)');
    $initial=['case_label'=>'Keep','koshop_seller_read_message_id'=>70];
    $seed=$db->prepare('INSERT INTO lh_chat VALUES(?,?,7,1,1)');
    $seed->execute([7,json_encode($initial)]);
    $a=new FlagFixtureChat(json_encode($initial));
    $b=clone $a;
    $stored=static function() use($db){return json_decode($db->query('SELECT chat_variables FROM lh_chat WHERE id=7')->fetchColumn(),true);};
    checkFlag(runFlagEndpoint($flagBranch,'star',$a,['value'=>true])['value']===true,'Explicit star must succeed.');
    $db->interleave=true;
    checkFlag(runFlagEndpoint($flagBranch,'pin',$b,['value'=>true])['value']===true,'Explicit pin must succeed from a stale loaded chat.');
    $current=$stored();
    checkFlag($current['koshop_starred']===1&&$current['koshop_pinned']===1&&$current['koshop_seller_read_message_id']===91&&$current['case_label']==='keep',
        'Independent flag updates must preserve other metadata and concurrent writes.');
    $b->chat_variables=json_encode($initial);
    checkFlag(runFlagEndpoint($flagBranch,'star',$b,[])['value']===false&&$stored()['koshop_starred']===0,
        'Toggle must be evaluated against current persisted state, not stale request state.');
    $before=$stored();
    checkFlag(runFlagEndpoint($flagBranch,'star',$b,['value'=>false])['value']===false&&$stored()===$before,
        'Repeating an explicit flag state must preserve all other values.');
    foreach (['{bad','[]','null','{"value":null}','{"value":""}','{"value":"unrecognized"}'] as $bad) {
        $response=runFlagEndpoint($flagBranch,'star',$b,$bad,true);
        checkFlag($response['httpStatus']===400 && $stored()===$before,'Malformed flag input must not toggle or overwrite a flag');
    }
    $large=runFlagEndpoint($flagBranch,'star',$b,json_encode(['value'=>true,'padding'=>str_repeat('x',4096)]),true);
    checkFlag($large['httpStatus']===413 && $stored()===$before,'Oversized flag request must not change flags');
    $db->exec('UPDATE lh_chat SET user_id=8 WHERE id=7');
    try { runFlagEndpoint($flagBranch,'star',$b,['value'=>true]); throw new RuntimeException('Stale transferred seller must not flag conversation'); }
    catch(KoshopIdempotencyException $e){checkFlag($e->httpStatus===404,'Transferred conversation must be hidden');}
    $db->exec('UPDATE lh_chat SET user_id=7,status=2 WHERE id=7');
    try { runFlagEndpoint($flagBranch,'pin',$b,['value'=>false]); throw new RuntimeException('Read-only seller must not flag conversation'); }
    catch(KoshopIdempotencyException $e){checkFlag($e->httpStatus===403,'Read-only conversation must reject mutation');}
    checkFlag($stored()===$before&&!$db->inTransaction(),'Denied mutation must leave flags unchanged and rollback.');
}
try {
    runConcurrentFlagStorageFixture(new FlagFixtureDb('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]),$flagBranch);
    // Explicit CI-only opt-in; temporary table on disposable MariaDB service.
    if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
        runConcurrentFlagStorageFixture(new FlagFixtureDb('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[
            PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false,
        ]),$flagBranch);
        echo "PASS MariaDB conversation flag compare-and-set fixture.\n";
    }
} finally { @unlink($GLOBALS['flagInputPath']); }
echo "PASS concurrent conversation flags: preserve metadata, retry conflict, current-state toggle and replay.\n";

class FlagTxnFaultDb extends PDO{
    public string $fault='';
    public function __construct(){
        parent::__construct('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[FlagTxnFaultStatement::class,[$this]]);
    }
    public function beginTransaction():bool{if($this->fault==='begin-false')return false;return parent::beginTransaction();}
    public function commit():bool{
        if($this->fault==='commit-false')return false;
        if($this->fault==='committed-false'){parent::commit();return false;}
        return parent::commit();
    }
}
class FlagTxnFaultStatement extends PDOStatement{
    protected function __construct(private FlagTxnFaultDb $db){}
    public function execute(?array $params=null):bool{
        if($this->db->fault==='read-false'&&str_starts_with($this->queryString,'SELECT chat_variables FROM lh_chat'))return false;
        if($this->db->fault==='write-false'&&str_starts_with($this->queryString,'UPDATE lh_chat SET chat_variables'))return false;
        return parent::execute($params);
    }
}
foreach(['commit-false','committed-false','begin-false','read-false','write-false'] as $fault){
    $tx=new FlagTxnFaultDb();
    $tx->exec('CREATE TABLE lh_chat(id INTEGER PRIMARY KEY,chat_variables TEXT)');
    $tx->prepare('INSERT INTO lh_chat VALUES(7,?)')->execute(['{"koshop_starred":0,"koshop_pinned":1}']);
    $before=$tx->query('SELECT chat_variables FROM lh_chat WHERE id=7')->fetchColumn();
    $authorize=static function(PDO $db){checkFlag($db->inTransaction(),'Flag authorizer must hold transaction');};
    $tx->fault=$fault;$failed=false;
    try{koshopPersistAuthorizedConversationFlag($tx,7,'star',['value'=>true],$authorize);}
    catch(RuntimeException $error){$failed=true;}
    checkFlag($failed&&!$tx->inTransaction(),'Flag mutation must not report false transaction result as success');
    $tx->fault='';$after=$tx->query('SELECT chat_variables FROM lh_chat WHERE id=7')->fetchColumn();
    if($fault==='committed-false')checkFlag(json_decode($after,true)['koshop_starred']===1,'Actual commit may precede lost acknowledgment');
    else checkFlag($after===$before,'Uncommitted flag update must leave stored data unchanged');
    checkFlag(koshopPersistAuthorizedConversationFlag($tx,7,'star',['value'=>true],$authorize)['value']===true,'Explicit flag retry remains idempotent');
    checkFlag(json_decode($tx->query('SELECT chat_variables FROM lh_chat WHERE id=7')->fetchColumn(),true)===['koshop_starred'=>1,'koshop_pinned'=>1],'Retry preserves independent pin');
}
echo "PASS flag query failures and unconfirmed transaction results preserve state.\n";
