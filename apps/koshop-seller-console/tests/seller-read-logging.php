<?php
function sellerReadLogCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$source = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$autoStart = strpos($source, 'function koshopAutoAcceptChat(');
$autoEnd = strpos($source, "\nfunction ", $autoStart + 1);
sellerReadLogCheck($autoStart !== false && $autoEnd !== false, 'Auto-accept helper must exist.');
$auto = substr($source, $autoStart, $autoEnd - $autoStart);
sellerReadLogCheck(strpos($auto, 'Could not persist or verify seller chat acceptance') !== false,
    'Failed or unverified acceptance must be logged without customer payloads.');
sellerReadLogCheck(strpos($auto, 'saveThis(') === false && strpos($auto,'throw new KoshopIdempotencyException(503') !== false,
    'An acceptance failure must propagate and roll back, not fall back to an unchecked broad save.');
sellerReadLogCheck(strpos($auto,'SELECT status,user_id,support_informed FROM lh_chat') !== false,
    'Native acceptance must be verified in the same transaction before success.');

$readStart = strpos($source, "if (\$action === 'read')");
$readEnd = strpos($source, "if (\$action === 'star'", $readStart + 1);
sellerReadLogCheck($readStart !== false && $readEnd !== false, 'Explicit read action must exist.');
$read = substr($source, $readStart, $readEnd - $readStart);
foreach (array(
    'LHC markAsRead failed; applying user_status fallback',
    'Failed to persist user_status fallback after read',
    'Failed to advance seller read cursor on explicit read',
    'Failed to persist legacy unread flags after explicit read'
) as $message) {
    sellerReadLogCheck(strpos($read, $message) !== false, 'Missing explicit-read diagnostic: ' . $message);
}
sellerReadLogCheck(strpos($read, 'throw $e;') !== false,
    'A failed stable read cursor must remain a failed request, not return false success.');

class SellerReadResponse extends RuntimeException {
    public int $status;
    public function __construct(int $status) { $this->status = $status; parent::__construct('captured read response'); }
}
function out($payload, $status = 200) { throw new SellerReadResponse((int)$status); }
function koshopAutoAcceptChat(...$args) { if (empty($GLOBALS['readFixtureReady'])) throw new RuntimeException('A non-POST read must not accept a conversation'); if(!empty($GLOBALS['readAcceptFault']))throw new KoshopIdempotencyException(503,'fixture acceptance unavailable'); $GLOBALS['readAccepted']++; }
function koshopOperatorDisplayName($operatorId) { return 'fixture'; }

// Exercise the actual admission block after shared token authentication.
// Wrong-method and unknown actions must exit before operator or ORM access.
$routeStart=strpos($source,'function koshopSellerRouteAdmission(');
$routeEnd=strpos($source,'// List/health actions have no chat target.',$routeStart);
sellerReadLogCheck($routeStart!==false&&$routeEnd>$routeStart,'Seller pre-ORM action admission must exist');
$admissionStart=strpos($source,'$routeAdmission=koshopSellerRouteAdmission(',$routeStart);
eval(substr($source,$routeStart,$admissionStart-$routeStart));
$admission=substr($source,$admissionStart,$routeEnd-$admissionStart);
$methods=['health'=>['GET','HEAD'],'unread'=>['GET'],'conversations'=>['GET'],'conversation'=>['GET'],'send-status'=>['GET'],'messages'=>['GET','POST'],'upload'=>['POST'],'cards'=>['POST'],'read'=>['POST'],'star'=>['POST'],'pin'=>['POST']];
foreach($methods as $route=>$allowed){
    $Params=['user_parameters_unordered'=>['action'=>$route,'id'=>'1']];
    foreach(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS','TRACE',''] as $method){
        $_SERVER['REQUEST_METHOD']=$method;
        try{eval($admission);sellerReadLogCheck(in_array($method,$allowed,true)&&$action===$route,'Invalid method reached operator/ORM boundary');}
        catch(SellerReadResponse $e){sellerReadLogCheck(!in_array($method,$allowed,true)&&$e->status===405,'Only supported methods may pass actual dispatch');}
    }
}
foreach([[],['health'],true,1,' transfer','unknown'] as $invalid){
    $Params=['user_parameters_unordered'=>['action'=>$invalid]];
    $_SERVER['REQUEST_METHOD']='POST';
    try{eval($admission);throw new RuntimeException('Malformed action reached operator/ORM boundary');}
    catch(SellerReadResponse $e){sellerReadLogCheck($e->status===404,'Unknown/malformed action must return 404');}
}
foreach([null,false,''] as $missing){
    $Params=['user_parameters_unordered'=>['action'=>$missing]];
    $_SERVER['REQUEST_METHOD']='GET';eval($admission);sellerReadLogCheck($action==='conversations','Native absent action remains legacy inbox alias');
}
$action = 'read';
$c = (object)array('id' => 1);
$operatorId = 1;
foreach (array('GET', 'HEAD', 'PUT', 'DELETE') as $method) {
    $_SERVER['REQUEST_METHOD'] = $method;
    try {
        eval($read);
        throw new RuntimeException('Non-POST read must return a response');
    } catch (SellerReadResponse $e) {
        sellerReadLogCheck($e->status === 405, 'Non-POST read must return HTTP 405');
    }
}

echo "PASS seller method and action guards before operator/ORM lookup.\n";
echo "PASS seller auto-accept and explicit-read persistence failures are observable.\n";

class ezcDbInstance {
    public static PDO $db;
    public static function get(): PDO { return self::$db; }
}
function koshopSafeProp($c,$key,$default) { return $c->$key ?? $default; }
function koshopChatVariables($c) { return json_decode($c->chat_variables,true) ?: []; }
function koshopInvalidateUnreadTotalCache($db) {}
function koshopOperatorCanReadChat($chat,$operatorId){return (int)$chat->user_id===(int)$operatorId;}
function koshopOperatorCanWriteChat($chat,$operatorId){return koshopOperatorCanReadChat($chat,$operatorId)&&(int)$chat->status!==2;}
class erLhcoreClassChat {
    public static int $readCalls=0;
    public static function markAsRead($c){
        self::$readCalls++;
        if (!empty($GLOBALS['privateNativeReadFailure'])) throw new RuntimeException('PRIVATE_NATIVE_READ_FIXTURE');
        $c->user_status=1;$c->updateThis(['update'=>['user_status']]);
    }
}
#[AllowDynamicProperties]
class FixtureSellerReadChat {
    public int $id=7;
    public function setState(array $row): void { foreach($row as $key=>$value) $this->$key=$value; }
    public function updateThis(array $params=[]): void {
        $fields=$params['update']??array('chat_variables','user_status','has_unread_messages','has_unread_op_messages','last_msg_id','user_id','dep_id','status');
        if(!empty($GLOBALS['silentReadCursor'])&&in_array('chat_variables',$fields,true))return;
        if(!empty($GLOBALS['privateFallbackReadFailure'])&&$fields===['user_status'])throw new RuntimeException('PRIVATE_FALLBACK_READ_FIXTURE');
        if(!empty($GLOBALS['privateCursorReadFailure'])&&in_array('chat_variables',$fields,true))throw new RuntimeException('PRIVATE_CURSOR_READ_FIXTURE');
        if(!empty($GLOBALS['privateLegacyReadFailure'])&&in_array('has_unread_messages',$fields,true))throw new RuntimeException('PRIVATE_LEGACY_READ_FIXTURE');
        $values=array_map(fn($name)=>$this->$name,$fields);$values[]=$this->id;
        ezcDbInstance::get()->prepare('UPDATE lh_chat SET '.implode(',',array_map(fn($name)=>$name.'=?',$fields)).' WHERE id=?')->execute($values);
    }
}
$idSource=file_get_contents(dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/operator-access.php');
$idStart=strpos($idSource,'function koshopOperatorNonNegativeId(');
$idEnd=strpos($idSource,"\n}\n",$idStart)+2;
eval(substr($idSource,$idStart,$idEnd-$idStart));
$helperStart=strpos($source,'function koshopConfirmSellerChatState(');
$helperEnd=strpos($source,'function koshopMarkBuyerRead(',$helperStart);
eval(substr($source,$helperStart,$helperEnd-$helperStart));
$authStart=strpos($source,'class KoshopIdempotencyException');
$authEnd=strpos($source,'function koshopExecuteIdempotentSellerReply(',$authStart);
eval(substr($source,$authStart,$authEnd-$authStart));
$readFixtureBranch=str_replace("'php://input'",'$GLOBALS["readFixtureInput"]',$read);
$GLOBALS['readFixtureInput']=tempnam(sys_get_temp_dir(),'koshop-read-fixture-');
function runSellerReadFixture($branch,$c,$payload){
    $operatorId=7;$action='read';$_SERVER['REQUEST_METHOD']='POST';
    file_put_contents($GLOBALS['readFixtureInput'],json_encode((object)$payload));
    try { eval($branch); } catch(SellerReadResponse $e) { return $e->status; }
    catch(KoshopIdempotencyException $e) { return $e->httpStatus; }
    throw new RuntimeException('Expected explicit read response');
}
function runSellerReadStorage(PDO $db,$branch){
    ezcDbInstance::$db=$db;$GLOBALS['readFixtureReady']=true;$GLOBALS['readAccepted']=0;erLhcoreClassChat::$readCalls=0;
    $db->exec('CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY,user_id INTEGER,dep_id INTEGER,status INTEGER,chat_variables TEXT,user_status INTEGER,has_unread_messages INTEGER,has_unread_op_messages INTEGER,last_msg_id INTEGER)');
    $db->exec('CREATE TEMPORARY TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER)');
    $db->prepare('INSERT INTO lh_chat VALUES(7,7,1,1,?,0,1,1,20)')->execute(['{"koshop_starred":1,"koshop_seller_read_message_id":5}']);
    $db->exec('INSERT INTO lh_msg VALUES(10,7),(20,7),(25,8)');
    $chat=new FixtureSellerReadChat();$chat->setState($db->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC));
    $stored=fn()=> $db->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC);
    sellerReadLogCheck(runSellerReadFixture($branch,$chat,['messageId'=>10])===200,'Displayed older message read must succeed');
    $row=$stored();$vars=json_decode($row['chat_variables'],true);
    sellerReadLogCheck($vars['koshop_seller_read_message_id']===10 && $vars['koshop_starred']===1 && (int)$row['user_status']===0 && (int)$row['has_unread_messages']===1 && erLhcoreClassChat::$readCalls===0,
        'Reading displayed message 10 must not mark newer message 20 read or clear unread');
    sellerReadLogCheck(runSellerReadFixture($branch,$chat,['messageId'=>25])===400,'Message ID from a different chat must be rejected');
    sellerReadLogCheck(runSellerReadFixture($branch,$chat,['messageId'=>20])===200 && erLhcoreClassChat::$readCalls===1,'Current latest read clears unread normally');
    $row=$stored();sellerReadLogCheck((int)$row['user_status']===1 && (int)$row['has_unread_messages']===0,'Latest read clears legacy indicators');
    $db->exec('INSERT INTO lh_msg VALUES(30,7)');$db->exec('UPDATE lh_chat SET last_msg_id=30,user_status=0,has_unread_messages=1,has_unread_op_messages=1 WHERE id=7');
    sellerReadLogCheck(runSellerReadFixture($branch,$chat,['messageId'=>10])===200,'Late old read must be idempotent');
    $row=$stored();$vars=json_decode($row['chat_variables'],true);
    sellerReadLogCheck($vars['koshop_seller_read_message_id']===20&&(int)$row['user_status']===0&&(int)$row['has_unread_messages']===1,'Late older read must not regress cursor or clear a new message');
    $db->exec('UPDATE lh_chat SET user_id=8 WHERE id=7');
    sellerReadLogCheck(runSellerReadFixture($branch,$chat,['messageId'=>30])===404,'Transferred session cannot mark read');
    $row=$stored();sellerReadLogCheck((int)$row['user_status']===0 && !$db->inTransaction(),'Denied read must roll back');
    echo 'PASS explicit visible read cursor and current ownership (' . $db->getAttribute(PDO::ATTR_DRIVER_NAME) . ')' . PHP_EOL;
}
try {
    runSellerReadStorage(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]),$readFixtureBranch);
    if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
        $db=new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]);
        runSellerReadStorage($db,$readFixtureBranch);
    }
} finally {@unlink($GLOBALS['readFixtureInput']);}

class SellerReadTxnFaultDb extends PDO{
    public string $fault='';
    public function __construct(){
        parent::__construct('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[SellerReadTxnFaultStatement::class,[$this]]);
    }
    public function beginTransaction():bool{if($this->fault==='begin-false')return false;return parent::beginTransaction();}
    public function commit():bool{
        if($this->fault==='commit-false')return false;
        if($this->fault==='committed-false'){parent::commit();return false;}
        return parent::commit();
    }
}
class SellerReadTxnFaultStatement extends PDOStatement{
    protected function __construct(private SellerReadTxnFaultDb $db){}
    public function execute(?array $params=null):bool{
        if($this->db->fault==='latest-false'&&str_starts_with($this->queryString,'SELECT id FROM lh_msg WHERE chat_id=? ORDER BY id DESC'))return false;
        if($this->db->fault==='own-false'&&str_starts_with($this->queryString,'SELECT id FROM lh_msg WHERE chat_id=? AND id=?'))return false;
        return parent::execute($params);
    }
    private function latestFetchError():bool{return $this->db->fault==='latest-fetch-error'&&str_starts_with($this->queryString,'SELECT id FROM lh_msg WHERE chat_id=? ORDER BY id DESC');}
    public function fetchColumn(int $column=0):mixed{if($this->latestFetchError())return false;return parent::fetchColumn($column);}
    public function errorCode():?string{if($this->latestFetchError())return 'HY000';return parent::errorCode();}
}
$GLOBALS['readFixtureInput']=tempnam(sys_get_temp_dir(),'koshop-read-transaction-');
try{
    foreach(['latest-false','latest-fetch-error','own-false','begin-false','commit-false','committed-false','acceptance-failure','cursor-noop'] as $fault){
        $tx=new SellerReadTxnFaultDb();ezcDbInstance::$db=$tx;$GLOBALS['readFixtureReady']=true;$GLOBALS['readAccepted']=0;erLhcoreClassChat::$readCalls=0;
        $tx->exec('CREATE TABLE lh_chat(id INTEGER PRIMARY KEY,user_id INTEGER,dep_id INTEGER,status INTEGER,chat_variables TEXT,user_status INTEGER,has_unread_messages INTEGER,has_unread_op_messages INTEGER,last_msg_id INTEGER)');
        $tx->exec('CREATE TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER)');
        $tx->prepare('INSERT INTO lh_chat VALUES(7,7,1,1,?,0,1,1,20)')->execute(['{"koshop_seller_read_message_id":5}']);
        $tx->exec('INSERT INTO lh_msg VALUES(10,7),(20,7)');
        $chat=new FixtureSellerReadChat();$chat->setState($tx->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC));
        $before=$tx->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC);
        $tx->fault=$fault;$GLOBALS['readAcceptFault']=$fault==='acceptance-failure';$GLOBALS['silentReadCursor']=$fault==='cursor-noop';
        sellerReadLogCheck(runSellerReadFixture($readFixtureBranch,$chat,['messageId'=>10])===503,'Failed read lookup/transaction must not confirm read: '.$fault);
        $tx->fault='';$GLOBALS['readAcceptFault']=false;$GLOBALS['silentReadCursor']=false;
        $after=$tx->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC);
        sellerReadLogCheck(!$tx->inTransaction()&&(int)$after['has_unread_messages']===1&&erLhcoreClassChat::$readCalls===0,'Failed latest lookup cannot mark newer messages read');
        if($fault==='committed-false')sellerReadLogCheck(json_decode($after['chat_variables'],true)['koshop_seller_read_message_id']===10,'Actual commit retains only displayed read cursor');
        else sellerReadLogCheck($after===$before,'Uncommitted read cannot change state');
        sellerReadLogCheck(runSellerReadFixture($readFixtureBranch,$chat,['messageId'=>10])===200,'Verified retry succeeds');
        $row=$tx->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC);
        sellerReadLogCheck(json_decode($row['chat_variables'],true)['koshop_seller_read_message_id']===10&&(int)$row['has_unread_messages']===1,'Retry preserves unread newer message');
    }
}finally{@unlink($GLOBALS['readFixtureInput']);}
echo "PASS seller visible read query errors and unconfirmed transaction retain newer unread.\n";


// Capture actual explicit-read diagnostics and distinguish recoverable native
// fallback from cursor/legacy persistence failures that must roll back.
$GLOBALS['readFixtureInput']=tempnam(sys_get_temp_dir(),'koshop-read-private-fixture-');
$log=tempnam(sys_get_temp_dir(),'koshop-read-log-');
$previousLog=ini_get('error_log');
try {
    ini_set('error_log',$log);
    foreach (['fallback','cursor','legacy'] as $fault) {
        $db=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        ezcDbInstance::$db=$db;$GLOBALS['readFixtureReady']=true;
        $db->exec('CREATE TABLE lh_chat(id INTEGER PRIMARY KEY,user_id INTEGER,dep_id INTEGER,status INTEGER,chat_variables TEXT,user_status INTEGER,has_unread_messages INTEGER,has_unread_op_messages INTEGER,last_msg_id INTEGER)');
        $db->exec('CREATE TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER)');
        $db->prepare('INSERT INTO lh_chat VALUES(7,7,1,1,?,0,1,1,20)')->execute(['{"koshop_seller_read_message_id":5}']);
        $db->exec('INSERT INTO lh_msg VALUES(20,7)');
        $chat=new FixtureSellerReadChat();$chat->setState($db->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC));
        $before=$db->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC);
        $GLOBALS['privateNativeReadFailure']=$GLOBALS['privateFallbackReadFailure']=$fault==='fallback';
        $GLOBALS['privateCursorReadFailure']=$fault==='cursor';
        $GLOBALS['privateLegacyReadFailure']=$fault==='legacy';
        $status=null;$error=null;
        try { $status=runSellerReadFixture($readFixtureBranch,$chat,['messageId'=>20]); }
        catch(RuntimeException $e) { $error=$e->getMessage(); }
        finally {
            foreach(['privateNativeReadFailure','privateFallbackReadFailure','privateCursorReadFailure','privateLegacyReadFailure'] as $key)$GLOBALS[$key]=false;
        }
        $after=$db->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC);
        sellerReadLogCheck(!$db->inTransaction(),'Read transaction must finish after failure');
        if($fault==='fallback')sellerReadLogCheck($status===200&&(int)$after['has_unread_messages']===0,'Verified eventual read remains successful');
        else sellerReadLogCheck($error==='PRIVATE_'.strtoupper($fault).'_READ_FIXTURE'&&$before===$after,'Persistence failure must propagate and roll back unchanged');
    }
    $diagnostic=file_get_contents($log);
    foreach(['LHC markAsRead failed; applying user_status fallback','Failed to persist user_status fallback after read',
        'Failed to advance seller read cursor on explicit read','Failed to persist legacy unread flags after explicit read'] as $stage)
        sellerReadLogCheck(strpos($diagnostic,$stage)!==false,'Retain stage diagnostic: '.$stage);
    sellerReadLogCheck(strpos($diagnostic,'PRIVATE_')===false,'Explicit-read diagnostics must not contain raw exception details');
} finally {
    ini_set('error_log',$previousLog);
    unlink($log);unlink($GLOBALS['readFixtureInput']);
}
echo "PASS seller read failure diagnostics without private exception details.\n";
