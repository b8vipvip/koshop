<?php
class erLhcoreClassModelChat {
    public const STATUS_CLOSED_CHAT = 2;
    public const STATUS_OPERATORS_CHAT = 4;
    public static bool $fetchFault=false;
    public static $fixtureRow=null;
    public static $fixtureCachedRow=null;
    public static function fetch($id,$useCache=true,$throwException=false){
        if(self::$fetchFault){if($throwException)throw new RuntimeException('native chat storage fixture unavailable');return false;}
        if($useCache&&self::$fixtureCachedRow!==null)return self::$fixtureCachedRow;
        return self::$fixtureRow??false;
    }
}
class OperatorFixtureUser {
    public int $id;
    public int $disabled = 0;
    public int $all_departments = 0;
    public int $cache_version = 1;
    public array $permissions = array();
    public function __construct($id, $allDepartments = 0, $permissions = array()) {
        $this->id = $id;
        $this->all_departments = $allDepartments;
        $this->permissions = $permissions;
    }
    public function hasAccessTo($module, $permission) {
        return !empty($this->permissions[$permission]);
    }
}
class erLhcoreClassModelUser {
    public static array $users = array();
    public static array $cached=array(),$fetchModes=array();
    public static bool $fetchFault=false;
    public static function fetch($id,$useCache=true,$throwException=false) {
        if(self::$fetchFault){if($throwException)throw new RuntimeException('fixture native storage unavailable');return false;}
        self::$fetchModes[]=[$id,$useCache];
        if($useCache&&isset(self::$cached[$id]))return self::$cached[$id];
        $user=isset(self::$users[$id])?clone self::$users[$id]:null;
        if($useCache&&$user!==null)self::$cached[$id]=$user;
        return $user;
    }
}
class erLhcoreClassUserDep {
    public static array $departments = array();
    public static array $readOnly = array();
    public static function getUserDepartaments($id, $version = 0) { return self::$departments[$id] ?? array(); }
    public static function getUserReadDepartments($id, $version = 0) { return self::$readOnly[$id] ?? array(); }
}
class ezcDbInstance {
    public static $connection;
    public static function get() { return self::$connection; }
}
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/operator-access.php';

function operatorAccessCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
function operatorFixture($id, $all = 0, $permissions = array(), $departments = array(), $readOnly = array(), $disabled = 0) {
    $user = new OperatorFixtureUser($id, $all, $permissions);
    $user->disabled = $disabled;
    erLhcoreClassModelUser::$users[$id] = $user;
    erLhcoreClassUserDep::$departments[$id] = $departments;
    erLhcoreClassUserDep::$readOnly[$id] = $readOnly;
}
function chatFixture($owner, $department, $status = 1) {
    return (object) array('user_id' => $owner, 'dep_id' => $department, 'status' => $status);
}

operatorAccessCheck(koshopOperatorIdFromRequest('17') === 17, 'A positive numeric operator ID must be accepted.');
operatorAccessCheck(koshopOperatorIdFromRequest('0') === 0 && koshopOperatorIdFromRequest('1 OR 1=1') === 0, 'Malformed operator IDs must fail closed.');

operatorFixture(10, 0, array(), array(5, 7), array(5));
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(10, 5), 10), 'An operator may read their assigned conversation.');
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(11, 5), 10), 'A different operator must not enumerate an assigned conversation.');
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(0, 5), 10), 'An unassigned conversation in an assigned department is readable.');
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(0, 6), 10), 'A conversation outside assigned departments must be hidden.');
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(0, 5), 10), 'Read-only department membership still permits reading.');
operatorAccessCheck(!koshopOperatorCanWriteChat(chatFixture(0, 5), 10), 'Read-only department membership must block writes.');
operatorAccessCheck(koshopOperatorCanWriteChat(chatFixture(0, 7), 10), 'A writable assigned department permits writes.');

operatorFixture(20, 1, array(), array(), array());
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(21, 0), 20), 'All-department users cannot read another operator assignment without remote permission.');
operatorFixture(22, 1, array('allowopenremotechat' => true), array(), array());
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(21, 0), 22), 'Remote-chat permission allows access to another operator assignment.');
operatorFixture(23, 1, array(), array(), array());
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(0, 0, 2), 23), 'Closed chats remain hidden without closed-chat permission.');
operatorFixture(24, 1, array('allowopenclosedchats' => true), array(), array());
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(0, 0, 2), 24), 'Closed-chat permission allows reading closed chats.');
operatorFixture(25, 1, array(), array(), array(), 1);
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(0, 0), 25), 'Disabled LHC operators must fail closed.');


$db = new PDO('sqlite::memory:', null, null, array(PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION));
ezcDbInstance::$connection = $db;
$db->exec('CREATE TABLE lh_chat (id INTEGER PRIMARY KEY, user_id INTEGER, dep_id INTEGER, status INTEGER, user_status INTEGER, chat_variables TEXT)');
$fixtures = array(
    array(1,11,0,1), array(2,0,5,1), array(3,11,5,1), array(4,11,7,4),
    array(5,0,6,1), array(6,10,5,1), array(7,0,5,2), array(8,11,0,2),
    array(9,11,5,4), array(10,0,6,1), array(11,20,6,1), array(12,21,6,1),
    array(13,0,6,2)
);
$insertChat = $db->prepare('INSERT INTO lh_chat (id,user_id,dep_id,status,user_status,chat_variables) VALUES (?,?,?,?,0,?)');
foreach ($fixtures as $fixture) $insertChat->execute(array($fixture[0],$fixture[1],$fixture[2],$fixture[3],'{}'));
$scoped = koshopGetOperatorChatBatch(10, null, 500);
$scopedIds = array_map(function ($chat) { return (int)$chat->id; }, $scoped);
operatorAccessCheck($scopedIds === array(9,6,4,2,1), 'Restricted unread scans must SQL-filter other operators, departments and closed chats.');
operatorAccessCheck(array_map(fn($chat)=>(int)$chat->id,koshopGetOperatorChatBatch(10,0,500))===$scopedIds,'Legacy explicit initial zero cursor remains compatible');
$nextScoped = koshopGetOperatorChatBatch(10, 6, 500);
$nextIds = array_map(function ($chat) { return (int)$chat->id; }, $nextScoped);
operatorAccessCheck($nextIds === array(4,2,1), 'Operator-scoped unread batches must preserve descending ID cursors.');
$allAssigned = koshopGetOperatorChatBatch(20, null, 500);
$allAssignedIds = array_map(function ($chat) { return (int)$chat->id; }, $allAssigned);
operatorAccessCheck($allAssignedIds === array(11,10,5,2), 'All-department operators without remote permission see only unassigned or own chats.');
operatorFixture(27, 0, array('allowopenremotechat'=>true), array(5), array());
$remoteDepartment = koshopGetOperatorChatBatch(27, null, 500);
$remoteDepartmentIds = array_map(function ($chat) { return (int)$chat->id; }, $remoteDepartment);
operatorAccessCheck($remoteDepartmentIds === array(9,6,3,2,1), 'Department remote permission must include other operators in assigned departments but exclude closed chats.');
operatorFixture(26, 1, array('allowopenremotechat'=>true,'allowopenclosedchats'=>true), array(), array());
$allVisible = koshopGetOperatorChatBatch(26, null, 500);
operatorAccessCheck(count($allVisible) === count($fixtures), 'Full-scope remote and closed permissions may see every chat for the safe aggregate path.');

$visible = koshopFilterChatsForOperator(array(chatFixture(10, 5), chatFixture(11, 5)), 10);
operatorAccessCheck(count($visible) === 1 && (int)$visible[0]->user_id === 10, 'Conversation lists must filter unauthorized chats before response serialization.');


$apiSource = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
operatorAccessCheck(is_string($apiSource) && strpos($apiSource, "require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/operator-access.php';") !== false, 'The chat API must load the operator policy.');
operatorAccessCheck(strpos($apiSource, '$c = koshopSellerRequireCurrentReadChat($id,$operatorId);')!==false
    &&strpos($apiSource, '$c = koshopSellerRequireCurrentReadChat($id,$operatorId);') < strpos($apiSource, "if (" . '$action' . " === 'send-status'")
    &&strpos($apiSource,'erLhcoreClassModelChat::fetch($id,false,true)')!==false,'Mutation and status entry must distinguish storage failure before the hidden conversation response.');
operatorAccessCheck(strpos($apiSource, 'koshopOperatorCanWriteChat($c, $operatorId)') !== false, 'Write actions must require write permission.');
operatorAccessCheck(strpos($apiSource, 'koshopFilterChatsForOperator($candidateChats, $operatorId)') !== false, 'Inbox results must be filtered before serialization.');
operatorAccessCheck(strpos($apiSource, 'koshopFilterChatsForOperator($batch, $operatorId)') !== false, 'Unread aggregates must exclude unauthorized conversations.');
operatorAccessCheck(strpos($apiSource, '$m->user_id = $operatorId;') !== false && strpos($apiSource, '$m->user_id = 1;') === false, 'Seller messages must use the authenticated mapped operator, never a hard-coded ID.');
operatorAccessCheck(strpos($apiSource, 'koshopAutoAcceptChat($c, $sellerName, $operatorId)') !== false, 'Chat auto-accept must use the mapped operator.');
operatorAccessCheck(strpos($apiSource, 'function () use ($db, $c, $id, $f, $type, $mime, $fileName, $sellerName, $thumbnailFile, $storedName, $thumbnailName, $dir, &$uploadAttached, $uploadId, $operatorId)') !== false, 'Media callback must capture the mapped operator ID.'); 
operatorAccessCheck(strpos($apiSource, 'function () use ($c, $id, $b, $sellerName, $operatorId)') !== false, 'Card callback must capture the mapped operator ID.');
operatorAccessCheck(strpos($apiSource, 'function () use ($c, $id, $content, $sellerName, $sellerAvatar, $operatorId)') !== false, 'Text callback must capture the mapped operator ID.');
operatorAccessCheck(strpos($apiSource, '$sellerName = koshopOperatorDisplayName($operatorId);') !== false, 'Seller display name must come from the mapped LHC operator, not the browser payload.');


echo "PASS seller operator authorization: mapped identity, department/owner scope, read-only writes, remote/closed permissions and fail-closed cases.\\n";

require_once dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-query-plan.php';
require_once dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-cache.php';
function koshopSafeProp($o,$n,$default=''){return $o->$n??$default;}
$varsStart=strpos($apiSource,'function koshopChatVariables(');
$varsEnd=strpos($apiSource,"\nfunction koshopBuyerName(", $varsStart);
eval(substr($apiSource,$varsStart,$varsEnd-$varsStart));
$unreadStart=strpos($apiSource,'function koshopUnreadCounts(');
$unreadEnd=strpos($apiSource,"\nfunction ",$unreadStart+1);
eval(substr($apiSource,$unreadStart,$unreadEnd-$unreadStart));
function fixtureLegacy($values){return 'koshop:'.base64_encode(json_encode($values));}
$raw=['koshop_user_id'=>'42','koshop_identity_verified'=>1,'koshop_starred'=>0,'koshop_pinned'=>1,'koshop_seller_read_message_id'=>10,'koshop_order_count'=>2];
$legacy=['koshop_user_id'=>'43','koshop_identity_verified'=>1,'koshop_guest_order_ids'=>['legacy-order'],'koshop_starred'=>1,'koshop_pinned'=>0,'koshop_seller_read_message_id'=>99,'koshop_order_count'=>9,'koshop_buyer_name'=>'legacy name'];
$chat=(object)['id'=>100,'user_status'=>0,'chat_variables'=>json_encode($raw),'identifier'=>fixtureLegacy($legacy)];
$merged=koshopChatVariables($chat);
operatorAccessCheck($merged['koshop_user_id']==='42' && $merged['koshop_identity_verified']===0 && $merged['koshop_guest_order_ids']===[],
    'Conflicting identity snapshots must not grant seller access to either registered or guest orders');
operatorAccessCheck($merged['koshop_starred']===0 && $merged['koshop_pinned']===1 && $merged['koshop_order_count']===2
    && $merged['koshop_seller_read_message_id']===10 && $merged['koshop_buyer_name']==='legacy name',
    'Current mutable values must win while legacy display fallback remains available');
$legacy['koshop_user_id']='';$legacy['koshop_identity_verified']=0;
$chat->identifier=fixtureLegacy($legacy);$merged=koshopChatVariables($chat);
operatorAccessCheck($merged['koshop_user_id']==='42' && $merged['koshop_identity_verified']===1,'Fresh verified binding must not be hidden by an old guest identifier');
$chat->identifier=fixtureLegacy(['koshop_user_id'=>'42','koshop_identity_verified'=>1,'koshop_seller_read_message_id'=>999]);
$chat->chat_variables='{}';$merged=koshopChatVariables($chat);
operatorAccessCheck($merged['koshop_user_id']==='42' && $merged['koshop_identity_verified']===1 && !isset($merged['koshop_seller_read_message_id']),
    'Legacy identity fallback must not introduce an unread cursor that SQL cannot see');
$chat->chat_variables=json_encode($raw);$chat->identifier='koshop:invalid!';
$merged=koshopChatVariables($chat);
operatorAccessCheck($merged['koshop_identity_verified']===0 && $merged['koshop_guest_order_ids']===[],'Malformed legacy identity must fail closed');
function currentMetadataUnreadFixture(PDO $db){
    ezcDbInstance::$connection=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $db->exec('CREATE TEMPORARY TABLE lh_chat (id INTEGER PRIMARY KEY,user_status INTEGER,chat_variables TEXT,identifier TEXT)');
    $db->exec($driver==='mysql'?'CREATE TEMPORARY TABLE lh_msg (id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER,time INTEGER, INDEX chat_user_id_id (chat_id,user_id,id))':'CREATE TEMPORARY TABLE lh_msg (id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER,time INTEGER)');
    $stmt=$db->prepare('INSERT INTO lh_chat VALUES(?,?,?,?)');
    $stmt->execute([100,0,'{"koshop_seller_read_message_id":10}',fixtureLegacy(['koshop_seller_read_message_id'=>99])]);
    $stmt->execute([101,0,'{}',fixtureLegacy(['koshop_seller_read_message_id'=>99])]);
    $db->exec('INSERT INTO lh_msg VALUES(10,100,0,1),(20,100,0,2),(21,101,0,3)');
    $chats=array_map(fn($row)=>(object)$row,$db->query('SELECT * FROM lh_chat ORDER BY id')->fetchAll(PDO::FETCH_ASSOC));
    $counts=koshopUnreadCounts($chats);
    operatorAccessCheck((int)($counts[100]??0)===1 && (int)($counts[101]??0)===1,'PHP unread fallback must use raw cursor or raw queued state');
    if($driver==='mysql') {
        $aggregate=$db->query(koshopBuildUnreadAggregateSql(true))->fetchAll(PDO::FETCH_KEY_PAIR);
        operatorAccessCheck((int)($aggregate[100]??0)===1 && (int)($aggregate[101]??0)===1,'MariaDB aggregate must agree with PHP fallback');
    }
    echo 'PASS current metadata unread authority (' . $driver . ')' . PHP_EOL;
}
currentMetadataUnreadFixture(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]));
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    currentMetadataUnreadFixture(new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]));
}


// SQL candidate scope must preserve the canonical policy. The grouped
// aggregate also rechecks each returned tuple instead of trusting SQL alone.
function scopedAggregateFixture(PDO $db) {
    ezcDbInstance::$connection=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $db->exec('CREATE TEMPORARY TABLE lh_chat (id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,status INTEGER NOT NULL,user_status INTEGER,chat_variables TEXT)');
    $db->exec($driver==='mysql'?'CREATE TEMPORARY TABLE lh_msg (id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER,time INTEGER, INDEX chat_user_id_id (chat_id,user_id,id))':'CREATE TEMPORARY TABLE lh_msg (id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER,time INTEGER)');
    $insert=$db->prepare('INSERT INTO lh_chat VALUES(?,?,?,?,?,?)');
    $msg=$db->prepare('INSERT INTO lh_msg VALUES(?,?,?,?)');
    $id=0;
    foreach([0,10,11,20,22,26] as $owner)foreach([0,5,6,7] as $dep)foreach([0,1,2,4] as $status) {
        $id++;
        $vars=$id%3===0?json_encode(['koshop_seller_read_message_id'=>$id*3+1]):($id%3===1?json_encode(['koshop_seller_read_at'=>1]):'{}');
        $insert->execute([$id,$owner,$dep,$status,0,$vars]);
        $msg->execute([$id*3+1,$id,0,1]);$msg->execute([$id*3+2,$id,0,2]);$msg->execute([$id*3+3,$id,7,3]);
    }
    $all=array_map(fn($r)=>(object)$r,$db->query('SELECT * FROM lh_chat ORDER BY id')->fetchAll(PDO::FETCH_ASSOC));
    foreach([10,20,22,23,24,26,27] as $operatorId){
        $context=koshopLoadOperatorContext($operatorId);
        $authorized=koshopFilterChatsForOperator($all,$operatorId);
        $ids=array_map(fn($chat)=>(int)$chat->id,$authorized);
        $scope=koshopBuildOperatorChatScope($context,$operatorId,'c');
        $select=$db->prepare('SELECT c.id FROM lh_chat AS c WHERE '.$scope['where'].' ORDER BY c.id');
        $select->execute($scope['params']);
        operatorAccessCheck(array_map('intval',$select->fetchAll(PDO::FETCH_COLUMN))===$ids,'Aliased SQL scope must preserve canonical policy across ownership/department/status combinations');
        if($driver==='mysql') {
            $expected=array_sum(koshopUnreadCounts($authorized));
            $actual=koshopComputeOperatorUnreadAggregate($db,$context,$operatorId);
            operatorAccessCheck($actual===$expected,'Grouped SQL count must equal canonical per-chat count for operator '.$operatorId);
            operatorAccessCheck(koshopComputeOperatorUnreadAggregate($db,$context,$operatorId+100)===null,'Mismatched operator identity must fail closed');
        } else {
            operatorAccessCheck(koshopComputeOperatorUnreadAggregate($db,$context,$operatorId)===null,'Non-MariaDB must keep existing fallback');
        }
    }
    if($driver==='mysql'){
        $db->exec('ALTER TABLE lh_msg DROP INDEX chat_user_id_id');
        operatorAccessCheck(koshopComputeOperatorUnreadAggregate($db,koshopLoadOperatorContext(10),10)===null,'Missing index must retain canonical fallback, not return unscoped/partial count');
    }
    echo 'PASS grouped unread SQL scope canonical parity ('.$driver.')'.PHP_EOL;
}
scopedAggregateFixture(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]));
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    scopedAggregateFixture(new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]));
}
operatorAccessCheck(strpos($apiSource,'koshopComputeOperatorUnreadAggregate(ezcDbInstance::get(), $operator, $operatorId)')!==false,'Production unread path must use scoped aggregate before PHP fallback');

foreach ([true,1.0,' 17','017',"17\n",[]] as $invalid)
    operatorAccessCheck(koshopOperatorIdFromRequest($invalid)===0,'Malformed mapped operator token must not alias an operator');
operatorAccessCheck(!koshopOperatorCanReadChat((object)['dep_id'=>0,'status'=>1],26),'Missing owner is not proof of an unrestricted chat');
operatorAccessCheck(!koshopOperatorCanReadChat((object)['user_id'=>0,'dep_id'=>null,'status'=>1],26),'Missing department metadata fails closed');
operatorAccessCheck(!koshopOperatorCanReadChat((object)['user_id'=>0,'dep_id'=>0,'status'=>'1.0'],26),'Invalid status metadata fails closed');

// Evaluate the actual locked write/status helpers with current SQLite rows.
// Prime the old ORM/session permission cache, then change only DB authority.
$authStart=strpos($apiSource,'class KoshopIdempotencyException');
$authEnd=strpos($apiSource,'function koshopUnreadCounts(',$authStart);
operatorAccessCheck($authStart!==false&&$authEnd>$authStart,'Actual seller authorizer helpers present');
eval(substr($apiSource,$authStart,$authEnd-$authStart));
$freshDb=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
ezcDbInstance::$connection=$freshDb;
$freshDb->exec('CREATE TABLE lh_chat(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,status INTEGER NOT NULL)');
$freshDb->exec('CREATE TABLE lh_userdep(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,ro INTEGER NOT NULL)');
$freshDb->exec('CREATE TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER)');
$freshDb->exec('CREATE TABLE lh_koshop_message_idempotency(chat_id INTEGER,action TEXT,request_id TEXT,message_id INTEGER,response_json TEXT)');
$freshDb->exec('INSERT INTO lh_chat VALUES(501,0,5,1),(502,99,0,1)');
$freshDb->exec('INSERT INTO lh_userdep VALUES(1,41,5,0)');
operatorFixture(41,0,[],[5],[]);
operatorAccessCheck(koshopOperatorCanWriteChat(chatFixture(0,5),41),'Old department context primes writable cache');
$chat=new class {public int $id=501;public bool $refreshed=false;public function setState(array $row){$this->refreshed=true;}};
$freshDb->exec('UPDATE lh_userdep SET ro=1 WHERE user_id=41');
$freshDb->beginTransaction();
try{koshopSellerReplyAuthorizer($chat,41)($freshDb);throw new RuntimeException('Stale writable department cache authorized a send');}
catch(KoshopIdempotencyException $e){operatorAccessCheck($e->httpStatus===403&&!$chat->refreshed,'Current read-only assignment denies physical write');}
finally{$freshDb->rollBack();}
$freshDb->exec('DELETE FROM lh_userdep WHERE user_id=41');
$freshDb->beginTransaction();
try{koshopSellerReplyAuthorizer($chat,41)($freshDb);throw new RuntimeException('Removed department still authorized read');}
catch(KoshopIdempotencyException $e){operatorAccessCheck($e->httpStatus===404&&!$chat->refreshed,'Removed department denies before write');}
finally{$freshDb->rollBack();}
operatorFixture(42,1,['allowopenremotechat'=>true],[],[]);
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(99,0),42),'Old remote role primes readable cache');
$key='seller-current-role-fixture';
$freshDb->exec('INSERT INTO lh_msg VALUES(77,502,42)');
$freshDb->prepare('INSERT INTO lh_koshop_message_idempotency VALUES(?,?,?,?,?)')->execute([502,'text',$key,77,'{"ok":true,"message":{"id":77,"content":"fixture"}}']);
operatorAccessCheck(koshopGetSellerReplyStatus(502,'text',$key,42)['status']==='committed','Currently permitted operator can reconcile');
operatorFixture(42,1,[],[],[]);
try{koshopGetSellerReplyStatus(502,'text',$key,42);throw new RuntimeException('Revoked remote role saw committed response');}
catch(KoshopIdempotencyException $e){operatorAccessCheck($e->httpStatus===404,'Current role revocation hides old response/record existence');}
operatorFixture(43,1,[],[],[]);
operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(0,0),43),'Enabled user primes request cache');
operatorFixture(43,1,[],[],[],1);
operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(0,0),43,true),'Disabled current user bypasses cached enabled model');
operatorAccessCheck(in_array([43,false],erLhcoreClassModelUser::$fetchModes,true),'Refresh uses native uncached model fetch');
echo "PASS locked write and status refresh current operator/department/role authority.\n";

if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    // Isolated hosted MariaDB only, using its actual locked read and current
    // department query. The test model still supplies synthetic role metadata.
    $mysql=new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]);
    ezcDbInstance::$connection=$mysql;
    $mysql->exec('CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,status INTEGER NOT NULL) ENGINE=InnoDB');
    $mysql->exec('CREATE TEMPORARY TABLE lh_userdep(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,ro INTEGER NOT NULL) ENGINE=InnoDB');
    $mysql->exec('CREATE TEMPORARY TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER) ENGINE=InnoDB');
    $mysql->exec('CREATE TEMPORARY TABLE lh_koshop_message_idempotency(chat_id INTEGER,action VARCHAR(16),request_id VARCHAR(128),message_id INTEGER,response_json TEXT) ENGINE=InnoDB');
    $mysql->exec('INSERT INTO lh_chat VALUES(501,0,5,1),(502,99,0,1)');
    $mysql->exec('INSERT INTO lh_userdep VALUES(1,141,5,0)');
    operatorFixture(141,0,[],[5],[]);
    operatorAccessCheck(koshopOperatorCanWriteChat(chatFixture(0,5),141),'MariaDB fixture caches old writable membership');
    $mysql->exec('UPDATE lh_userdep SET ro=1 WHERE user_id=141');
    $chat=new class {public int $id=501;public bool $refreshed=false;public function setState(array $row){$this->refreshed=true;}};
    $mysql->beginTransaction();
    try{koshopSellerReplyAuthorizer($chat,141)($mysql);throw new RuntimeException('Stale department permission passed MariaDB FOR UPDATE');}
    catch(KoshopIdempotencyException $e){operatorAccessCheck($e->httpStatus===403&&!$chat->refreshed,'MariaDB locked write must refresh read-only authority');}
    finally{$mysql->rollBack();}
    operatorFixture(142,1,['allowopenremotechat'=>true],[],[]);
    operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(99,0),142),'MariaDB fixture caches old remote role');
    $key='seller-current-mysql-fixture';
    $mysql->exec('INSERT INTO lh_msg VALUES(77,502,142)');
    $mysql->prepare('INSERT INTO lh_koshop_message_idempotency VALUES(?,?,?,?,?)')->execute([502,'text',$key,77,'{"ok":true,"message":{"id":77,"content":"fixture"}}']);
    operatorAccessCheck(koshopGetSellerReplyStatus(502,'text',$key,142)['status']==='committed','Current role permits MariaDB status');
    operatorFixture(142,1,[],[],[]);
    try{koshopGetSellerReplyStatus(502,'text',$key,142);throw new RuntimeException('Revoked MariaDB role saw status');}
    catch(KoshopIdempotencyException $e){operatorAccessCheck($e->httpStatus===404,'Revoked role hides MariaDB status');}
    echo "PASS actual MariaDB locked write and status authority refresh.\n";
}

function operatorUnreadSparseFallbackFixture(PDO $db,$operatorId,$apiSource){
    ezcDbInstance::$connection=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $db->exec('CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY,user_id VARCHAR(32) NULL,dep_id INTEGER NOT NULL,status INTEGER NOT NULL,user_status INTEGER NOT NULL,chat_variables TEXT)');
    $db->exec('CREATE TEMPORARY TABLE lh_userdep(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,ro INTEGER NOT NULL)');
    $db->exec($driver==='mysql'?'CREATE TEMPORARY TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER,time INTEGER,INDEX chat_user_id_id(chat_id,user_id,id))':'CREATE TEMPORARY TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER,time INTEGER)');
    $insert=$db->prepare('INSERT INTO lh_chat VALUES(?,?,0,1,0,?)');
    $msg=$db->prepare('INSERT INTO lh_msg VALUES(?,?,0,100)');
    for($i=1;$i<=620;$i++){
        // Synthetic malformed legacy column: SQL numeric comparison can
        // admit fractional text while the canonical ID parser denies it.
        // The newest complete raw batch is hidden by the second check.
        $insert->execute([$i,$i<=120?'0':'1.5','{}']);
        if($i<=120)$msg->execute([$i,$i]);
    }
    operatorFixture($operatorId,0,[],[],[]);
    $start=strpos($apiSource,'        $count = 0;',strpos($apiSource,"if (\$action === 'unread')"));
    $end=strpos($apiSource,"        out(array('ok' => true, 'count' => koshopUnreadCountIfCurrent(",$start);
    operatorAccessCheck($start!==false&&$end>$start,'Actual unread fallback loop exists');
    $operator=koshopUnreadOperatorContext($operatorId);
    $unreadStartedNs=hrtime(true);
    eval(substr($apiSource,$start,$end-$start));
    operatorAccessCheck($count===120,'Fully filtered first raw batch must not hide older authorized unread messages');
    echo "PASS native-schema (no identifier column) fully filtered raw unread batch advances cursor ($driver).\n";
}
operatorUnreadSparseFallbackFixture(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]),55,$apiSource);
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    operatorUnreadSparseFallbackFixture(new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]),155,$apiSource);
}

class SellerAuthorizationFaultDb extends PDO{
    public string $fault='';
    public function __construct($dsn='sqlite::memory:',$username=null,$password=null){
        parent::__construct($dsn,$username,$password,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[SellerAuthorizationFaultStatement::class,[$this]]);
    }
    public function prepare(string $query,array $options=[]):PDOStatement|false{
        if($this->fault==='prepare-false'&&str_starts_with($query,'SELECT * FROM lh_chat WHERE id'))return false;
        return parent::prepare($query,$options);
    }
}
class SellerAuthorizationFaultStatement extends PDOStatement{
    protected function __construct(private SellerAuthorizationFaultDb $db){}
    private function authQuery():bool{return str_starts_with($this->queryString,'SELECT * FROM lh_chat WHERE id');}
    public function execute(?array $params=null):bool{
        if($this->db->fault==='execute-false'&&$this->authQuery())return false;
        return parent::execute($params);
    }
    public function fetch(int $mode=PDO::FETCH_DEFAULT,int $cursorOrientation=PDO::FETCH_ORI_NEXT,int $cursorOffset=0):mixed{
        if($this->db->fault==='fetch-error'&&$this->authQuery())return false;
        return parent::fetch($mode,$cursorOrientation,$cursorOffset);
    }
    private function departmentError():bool{return $this->db->fault==='department-fetch-error'&&str_starts_with($this->queryString,'SELECT dep_id, ro FROM lh_userdep');}
    public function fetchAll(int $mode=PDO::FETCH_DEFAULT,mixed ...$args):array{
        if($this->departmentError())return [];
        return parent::fetchAll($mode,...$args);
    }
    public function errorCode():?string{
        if(($this->db->fault==='fetch-error'&&$this->authQuery())||$this->departmentError())return 'HY000';
        return parent::errorCode();
    }
}

class CapturedSellerEntry extends RuntimeException {
    public function __construct(public int $status,public array $payload){parent::__construct('captured seller authority entry');}
}
function out($payload,$status=200){throw new CapturedSellerEntry((int)$status,$payload);}
function strictSellerEntryFixture($operatorId,$route='send-status'){
    global $apiSource;
    $start=strpos($apiSource,'$c = koshopSellerRequireCurrentReadChat($id,$operatorId);');
    $end=strpos($apiSource,"if (\$action === 'send-status'",$start);
    operatorAccessCheck($start!==false&&$end>$start,'Actual seller mutation/status authority entry exists');
    $action=$route;$id=7;$_SERVER['REQUEST_METHOD']='GET';
    try{eval(substr($apiSource,$start,$end-$start));return 200;}
    catch(CapturedSellerEntry $e){return $e->status;}
    catch(KoshopIdempotencyException $e){return $e->httpStatus;}
}
function verifyOperatorAuthFault(SellerAuthorizationFaultDb $authDb,$operatorId){
ezcDbInstance::$connection=$authDb;
$driver=$authDb->getAttribute(PDO::ATTR_DRIVER_NAME);
$authDb->exec('CREATE TEMPORARY TABLE lh_userdep(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,ro INTEGER NOT NULL)'.($driver==='mysql'?' ENGINE=InnoDB':''));
$authDb->exec('CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,status INTEGER NOT NULL)'.($driver==='mysql'?' ENGINE=InnoDB':''));
$authDb->prepare('INSERT INTO lh_userdep VALUES(1,?,5,1)')->execute([$operatorId]);
$authDb->prepare('INSERT INTO lh_chat VALUES(7,?,0,1)')->execute([$operatorId]);
operatorFixture($operatorId,1,['allowopenremotechat'=>true],[5],[5]);
operatorAccessCheck(!koshopOperatorCanWriteChat(chatFixture(0,5),$operatorId,true),'Read-only department is denied for all-department operator');
$authDb->fault='department-fetch-error';
operatorAccessCheck(!koshopOperatorCanWriteChat(chatFixture(0,5),$operatorId,true),'Failed current department fetch must not turn read-only department into writable');
$authDb->fault='';
operatorAccessCheck(!koshopOperatorCanWriteChat(chatFixture(0,5),$operatorId,true),'Known read-only department stays denied after retry');
$authDb->exec('UPDATE lh_userdep SET ro=0');
operatorAccessCheck(koshopOperatorCanWriteChat(chatFixture(0,5),$operatorId,true),'Verified writable membership still permits write');
foreach(['execute-false','fetch-error','prepare-false'] as $fault){
    $chat=new class{public int $id=7;public bool $refreshed=false;public function setState(array $row){$this->refreshed=true;}};
    $authDb->fault=$fault;$authDb->beginTransaction();
    try{koshopSellerReplyAuthorizer($chat,$operatorId)($authDb);throw new RuntimeException('Unverified authorization granted');}
    catch(KoshopIdempotencyException $e){operatorAccessCheck($e->httpStatus===503&&!$chat->refreshed,'Failed seller auth storage cannot act as real permission denial or authorize write');}
    finally{$authDb->rollBack();}
}
$authDb->fault='';$authDb->beginTransaction();
try{koshopSellerReplyAuthorizer($chat,$operatorId)($authDb);operatorAccessCheck($chat->refreshed,'Authorized retry refreshes current chat');}
finally{$authDb->rollBack();}
$authDb->exec('CREATE TEMPORARY TABLE lh_koshop_message_idempotency(chat_id INTEGER,action VARCHAR(16),request_id VARCHAR(128),message_id INTEGER,response_json TEXT)'.($driver==='mysql'?' ENGINE=InnoDB':''));
$authDb->exec('CREATE TEMPORARY TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER)'.($driver==='mysql'?' ENGINE=InnoDB':''));
$authDb->prepare('INSERT INTO lh_msg VALUES(77,7,?)')->execute([$operatorId]);
$key='committed-fault-fixture-key';
$authDb->prepare('INSERT INTO lh_koshop_message_idempotency VALUES(?,?,?,?,?)')->execute([7,'text',$key,77,'{"ok":true,"message":{"id":77,"content":"fixture"}}']);
foreach(['department-fetch-error','native-user-fetch-error'] as $fault){
    $authDb->fault=$fault;erLhcoreClassModelUser::$fetchFault=$fault==='native-user-fetch-error';
    try{
        try{koshopGetSellerReplyStatus(7,'text',$key,$operatorId);throw new RuntimeException('Unverified current authority revealed status');}
        catch(KoshopIdempotencyException $e){operatorAccessCheck($e->httpStatus===503,'Unavailable current authority cannot become a definitive 404/403 send status');}
        $authDb->beginTransaction();$chat->refreshed=false;
        try{koshopSellerReplyAuthorizer($chat,$operatorId)($authDb);throw new RuntimeException('Unverified current authority granted reply');}
        catch(KoshopIdempotencyException $e){operatorAccessCheck($e->httpStatus===503&&!$chat->refreshed,'Unavailable current authority must not acknowledge a definite send denial');}
        finally{$authDb->rollBack();}
    }finally{erLhcoreClassModelUser::$fetchFault=false;$authDb->fault='';}
    operatorAccessCheck(koshopGetSellerReplyStatus(7,'text',$key,$operatorId)['status']==='committed','Verified recovery must reconcile original committed token');
}
erLhcoreClassModelChat::$fixtureRow=(object)$authDb->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC);
erLhcoreClassModelChat::$fetchFault=true;
operatorAccessCheck(strictSellerEntryFixture($operatorId)===503,'Native nonthrowing chat fetch must not mask storage failure as definite 404 at status entry');
erLhcoreClassModelChat::$fetchFault=false;
operatorAccessCheck(strictSellerEntryFixture($operatorId)===200,'Verified current status entry recovers after storage is available');
$authDb->fault='department-fetch-error';
operatorAccessCheck(strictSellerEntryFixture($operatorId)===503,'Entry permission failure remains unavailable before loading send result');
$authDb->fault='';
erLhcoreClassModelChat::$fixtureRow=null;
operatorAccessCheck(strictSellerEntryFixture($operatorId)===404,'Confirmed absent chat remains hidden as 404');
echo 'PASS current role/department storage faults retain uncertain seller outcome ('.$driver.").\n";
echo 'PASS failed department fetch remains fail-closed and seller authorization storage unavailable ('.$driver.").\n";
}

// Read actual endpoint blocks with a fixture that changes native chat/role
// authority after message rows load, before any content is serialized.
require_once dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/message-page-request.php';
class erLhcoreClassModelmsg{
    public static $afterQuery=null;
    public static function getList($params){
        $id=$params['filter']['chat_id'];
        $q=ezcDbInstance::get()->prepare('SELECT id,chat_id,user_id FROM lh_msg WHERE chat_id=? ORDER BY id DESC');
        $q->execute([$id]);$rows=$q->fetchAll(PDO::FETCH_OBJ);
        if(self::$afterQuery!==null)(self::$afterQuery)();
        return $rows;
    }
}
function koshopMessageItem($message,$chat){return ['id'=>(int)$message->id,'content'=>'fixture-private-message'];}
function sellerReadPageFixture($operatorId,$initial){
    global $apiSource;
    $start=strpos($apiSource,"if (\$action === 'messages') {");
    $end=strpos($apiSource,"if (\$action === 'read') {",$start);
    operatorAccessCheck($start!==false&&$end>$start,'Actual seller messages detail exists');
    $id=7;$action='messages';$c=$initial;$_GET=['limit'=>'50'];$_SERVER['REQUEST_METHOD']='GET';
    try{eval(substr($apiSource,$start,$end-$start));throw new RuntimeException('Missing page response');}
    catch(CapturedSellerEntry $e){return ['status'=>$e->status,'payload'=>$e->payload];}
    catch(KoshopIdempotencyException $e){return ['status'=>$e->httpStatus,'payload'=>['ok'=>false]];}
}
function verifySellerDetailReadAuthority(SellerAuthorizationFaultDb $db,$operatorId){
    ezcDbInstance::$connection=$db;$driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $suffix=$driver==='mysql'?' ENGINE=InnoDB':'';
    $db->exec('CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,status INTEGER NOT NULL)'.$suffix);
    $db->exec('CREATE TEMPORARY TABLE lh_userdep(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,ro INTEGER NOT NULL)'.$suffix);
    $db->exec('CREATE TEMPORARY TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER)'.$suffix);
    $db->exec('INSERT INTO lh_chat VALUES(7,0,5,1),(8,0,6,1)');
    $db->exec('INSERT INTO lh_msg VALUES(77,7,0),(88,8,0)');
    $db->prepare('INSERT INTO lh_userdep VALUES(1,?,5,0)')->execute([$operatorId]);
    operatorFixture($operatorId,0,[],[5],[]);
    $fresh=function()use($db){erLhcoreClassModelChat::$fixtureRow=(object)$db->query('SELECT * FROM lh_chat WHERE id=7')->fetch(PDO::FETCH_ASSOC);};
    $fresh();$old=erLhcoreClassModelChat::$fixtureRow;
    operatorAccessCheck(koshopOperatorCanReadChat($old,$operatorId),'Initial cached department is authorized');
    try{
        erLhcoreClassModelmsg::$afterQuery=function()use($db,$fresh){$db->exec('UPDATE lh_chat SET dep_id=6 WHERE id=7');$fresh();};
        $page=sellerReadPageFixture($operatorId,$old);
        operatorAccessCheck($page['status']===404&&!isset($page['payload']['items']),'Transfer during read must not return prior shop message content or cursors');
        erLhcoreClassModelmsg::$afterQuery=null;
        erLhcoreClassModelChat::$fixtureCachedRow=$old;
        operatorAccessCheck(strictSellerEntryFixture($operatorId,'conversation')===404,'Conversation entry must bypass stale native cached ownership');
        erLhcoreClassModelChat::$fixtureCachedRow=null;
        $db->exec('UPDATE lh_chat SET dep_id=5 WHERE id=7');$fresh();
        erLhcoreClassModelmsg::$afterQuery=function()use($db){$db->exec('DELETE FROM lh_userdep WHERE dep_id=5');};
        $page=sellerReadPageFixture($operatorId,$old);
        operatorAccessCheck($page['status']===404&&!isset($page['payload']['items']),'Department revocation during read must hide prior message content');
        $db->prepare('INSERT INTO lh_userdep VALUES(1,?,5,0)')->execute([$operatorId]);
        erLhcoreClassModelmsg::$afterQuery=function()use($operatorId){erLhcoreClassModelUser::$users[$operatorId]->disabled=1;};
        $page=sellerReadPageFixture($operatorId,$old);
        operatorAccessCheck($page['status']===404&&!isset($page['payload']['items']),'Disabled operator during query cannot read returned message data');
        erLhcoreClassModelUser::$users[$operatorId]->disabled=0;
        erLhcoreClassModelmsg::$afterQuery=function()use($db){$db->fault='department-fetch-error';};
        $page=sellerReadPageFixture($operatorId,$old);
        operatorAccessCheck($page['status']===503&&!isset($page['payload']['items']),'Failed current department lookup after query remains unavailable');
        $db->fault='';
        erLhcoreClassModelmsg::$afterQuery=function(){erLhcoreClassModelChat::$fetchFault=true;};
        $page=sellerReadPageFixture($operatorId,$old);
        operatorAccessCheck($page['status']===503&&!isset($page['payload']['items']),'Unavailable current chat after query is retryable, not authoritative absence or successful page');
        operatorAccessCheck(strictSellerEntryFixture($operatorId,'messages')===503,'Missing native storage at detail entry is retryable');
        erLhcoreClassModelChat::$fetchFault=false;
        erLhcoreClassModelmsg::$afterQuery=null;$fresh();
        $page=sellerReadPageFixture($operatorId,$old);
        operatorAccessCheck($page['status']===200&&array_column($page['payload']['items'],'id')===[77],'Verified current permission recovers original page without cross-shop messages');
        operatorAccessCheck(strictSellerEntryFixture($operatorId,'conversation')===200,'Current authorized conversation remains accessible');
    }finally{
        $db->fault='';erLhcoreClassModelmsg::$afterQuery=null;erLhcoreClassModelChat::$fetchFault=false;erLhcoreClassModelChat::$fixtureCachedRow=null;erLhcoreClassModelChat::$fixtureRow=null;
    }
    echo 'PASS seller detail/history post-query authority and temporary availability ('.$driver.").\n";
}
verifySellerDetailReadAuthority(new SellerAuthorizationFaultDb(),961);
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
  verifySellerDetailReadAuthority(new SellerAuthorizationFaultDb('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root'),1961);
}


// Execute the actual unread route with real current user/department
// authorization and injected results at the cache/aggregate/batch boundary.
// No production cache, TTL or lock policy is changed by this fixture.
function fixtureUnreadCache($db){
    $GLOBALS['unreadRouteCalls'][]='cache';
    if($GLOBALS['unreadRouteStage']==='cache')($GLOBALS['unreadRouteAfter'])();
    return $GLOBALS['unreadRouteCache'];
}
function fixtureUnreadAggregate($db,$context,$operatorId){
    $GLOBALS['unreadRouteCalls'][]='aggregate';
    if($GLOBALS['unreadRouteStage']==='aggregate')($GLOBALS['unreadRouteAfter'])();
    return $GLOBALS['unreadRouteAggregate'];
}
function fixtureUnreadBatch($operatorId,$beforeId,$limit){
    $GLOBALS['unreadRouteCalls'][]='batch';
    if($GLOBALS['unreadRouteStage']==='batch')($GLOBALS['unreadRouteAfter'])();
    return ['rawCount'=>0,'chats'=>[],'nextBeforeId'=>null,'hasMore'=>false];
}
function runUnreadAuthorityFixture($operatorId,$cache,$aggregate,$stage='',?Closure $after=null){
    global $apiSource;
    $start=strpos($apiSource,"if (\$action === 'unread') {");
    $end=strpos($apiSource,"if (\$action === 'conversations') {",$start);
    operatorAccessCheck($start!==false&&$end>$start,'Actual unread route available');
    $branch=substr($apiSource,$start,$end-$start);
    $replace=['koshopGetCachedUnreadTotal('=>'fixtureUnreadCache(','koshopComputeOperatorUnreadAggregate('=>'fixtureUnreadAggregate(','koshopGetOperatorChatBatchPage('=>'fixtureUnreadBatch('];
    foreach($replace as $old=>$new)operatorAccessCheck(substr_count($branch,$old)===1,'Actual unread result boundary exists: '.$old);
    $branch=strtr($branch,$replace);
    $GLOBALS['unreadRouteCalls']=[];$GLOBALS['unreadRouteCache']=$cache;$GLOBALS['unreadRouteAggregate']=$aggregate;
    $GLOBALS['unreadRouteStage']=$stage;$GLOBALS['unreadRouteAfter']=$after??static function(){};
    $action='unread';
    try{eval($branch);throw new RuntimeException('Unread route did not return');}
    catch(CapturedSellerEntry $e){return ['status'=>$e->status,'payload'=>$e->payload,'calls'=>$GLOBALS['unreadRouteCalls']];}
    catch(KoshopIdempotencyException $e){return ['status'=>$e->httpStatus,'payload'=>['ok'=>false],'calls'=>$GLOBALS['unreadRouteCalls']];}
}
function verifyUnreadCurrentAuthority(PDO $db,int $operatorId){
    ezcDbInstance::$connection=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $db->exec('CREATE TEMPORARY TABLE lh_userdep(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL,dep_id INTEGER NOT NULL,ro INTEGER NOT NULL)'.($driver==='mysql'?' ENGINE=InnoDB':''));
    $db->prepare('INSERT INTO lh_userdep VALUES(1,?,5,0)')->execute([$operatorId]);
    $all=['allowopenremotechat'=>true,'allowopenclosedchats'=>true];
    operatorFixture($operatorId,1,$all,[5],[]);
    operatorAccessCheck(koshopOperatorCanReadChat(chatFixture(99,9),$operatorId),'Prime cached global read authority');
    $r=runUnreadAuthorityFixture($operatorId,123,3);
    operatorAccessCheck($r['status']===200&&$r['payload']['count']===123&&$r['calls']===['cache'],'Verified stable all-scope operator retains global cache fast path');
    $r=runUnreadAuthorityFixture($operatorId,123,3,'cache',function()use($operatorId){operatorFixture($operatorId,0,[],[5],[]);});
    operatorAccessCheck($r['status']===403&&!isset($r['payload']['count'])&&$r['calls']===['cache'],
        'Global aggregate awaiting response must not escape after role restriction');
    operatorFixture($operatorId,1,$all,[5],[]);
    // The initial gate must use current authority even if the request cache
    // previously represented a different role.
    koshopLoadOperatorContext($operatorId,true,true);
    operatorFixture($operatorId,0,[],[5],[]);
    $r=runUnreadAuthorityFixture($operatorId,123,3);
    operatorAccessCheck($r['status']===200&&$r['payload']['count']===3&&$r['calls']===['aggregate'],
        'Current restricted role must never consume global cached aggregate');
    $r=runUnreadAuthorityFixture($operatorId,null,3,'aggregate',function()use($db){$db->exec('DELETE FROM lh_userdep WHERE dep_id=5');});
    operatorAccessCheck($r['status']===403&&!isset($r['payload']['count']),'Scoped aggregate must be discarded after department removal');
    $db->prepare('INSERT INTO lh_userdep VALUES(1,?,5,0)')->execute([$operatorId]);
    $r=runUnreadAuthorityFixture($operatorId,null,null,'batch',function()use($operatorId){erLhcoreClassModelUser::$users[$operatorId]->disabled=1;});
    operatorAccessCheck($r['status']===403&&!isset($r['payload']['count']),'Fallback scan cannot acknowledge stale badge after operator disabled');
    erLhcoreClassModelUser::$users[$operatorId]->disabled=0;
    erLhcoreClassModelUser::$fetchFault=true;
    try{
        $r=runUnreadAuthorityFixture($operatorId,123,3);
        operatorAccessCheck($r['status']===503&&!isset($r['payload']['count'])&&$r['calls']===[],'Initial authority storage outage must not become definite denial or cached result');
    }finally{erLhcoreClassModelUser::$fetchFault=false;}
    $r=runUnreadAuthorityFixture($operatorId,null,3,'aggregate',function(){erLhcoreClassModelUser::$fetchFault=true;});
    try{operatorAccessCheck($r['status']===503&&!isset($r['payload']['count']),'Authority storage failure after aggregate must remain unavailable');}
    finally{erLhcoreClassModelUser::$fetchFault=false;}
    $r=runUnreadAuthorityFixture($operatorId,null,3);
    operatorAccessCheck($r['status']===200&&$r['payload']['count']===3,'Authorized retry recovers the scoped badge');
    echo "PASS unread route cache/aggregate/fallback current authority and availability ($driver).\n";
}
verifyUnreadCurrentAuthority(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]),971);
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    verifyUnreadCurrentAuthority(new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]),1971);
}

verifyOperatorAuthFault(new SellerAuthorizationFaultDb(),901);
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    verifyOperatorAuthFault(new SellerAuthorizationFaultDb('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root'),1901);
}

foreach([
    [902,'invalid',902,1,[]],
    [903,0,'903x',1,[]],
    [904,0,904,'malformed',[]],
    [905,0,905,0,['5x']]
] as [$id,$disabled,$identity,$all,$departments]){
    $user=new class{
        public $id,$disabled,$all_departments;
        public $cache_version=1;
        public function hasAccessTo($module,$permission){return true;}
    };
    $user->id=$identity;$user->disabled=$disabled;$user->all_departments=$all;
    erLhcoreClassModelUser::$users[$id]=$user;
    erLhcoreClassUserDep::$departments[$id]=$departments;
    erLhcoreClassUserDep::$readOnly[$id]=[];
    operatorAccessCheck(!koshopOperatorCanReadChat(chatFixture(0,$id===905?5:0),$id),'Malformed native user/membership metadata cannot grant permission');
}
echo "PASS malformed mapped operator identity and cached department metadata fail closed.\n";
