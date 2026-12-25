<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-query-plan.php';
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/unread-cache.php';

function checkPlan(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$plan = koshopBuildUnreadQueryPlan(array(
    array('chat_id' => 10, 'has_read_message_id' => true, 'read_message_id' => 200, 'user_status' => 1),
    array('chat_id' => 11, 'has_read_at' => true, 'read_at' => 1700000000, 'user_status' => 1),
    array('chat_id' => 12, 'user_status' => 0),
    array('chat_id' => 13, 'user_status' => 1),
));

checkPlan(substr_count($plan['where'], '(chat_id = ?') === 3, 'Only chats with a read cursor or pending state should be included.');
checkPlan($plan['params'] === array(10, 0, 200, 11, 0, 1700000000, 12, 0, 0), 'Message ID cursors must take precedence over second-resolution timestamps.');
checkPlan(strpos($plan['where'], 'id > ?') !== false, 'New chats must use stable message ID cursors.');
checkPlan(strpos($plan['where'], 'user_id = ?') !== false, 'Buyer-message filter must be part of each cursor branch.');
checkPlan(substr_count($plan['where'], 'user_id = ?') === 3, 'Buyer-message filtering must be inside each OR branch for composite-index range access.');

$empty = koshopBuildUnreadQueryPlan(array(array('chat_id' => 20, 'user_status' => 1)));
checkPlan($empty['where'] === '' && $empty['params'] === array(), 'An active chat without a read marker must not be counted as unread.');

echo "PASS unread query plan: batched ID cursor and legacy timestamp conditions are parameterized.\\n";

class erLhcoreClassModelChat {
    public static $rows;
    public static $pages = 0;
    public static $visited = [];

    public static function getList($params) {
        $rows = self::$rows;
        if (isset($params['filter']['user_status'])) {
            $status = $params['filter']['user_status'];
            $rows = array_values(array_filter($rows, fn($row) => $row->user_status === $status));
        }
        if (isset($params['filterlt']['id'])) {
            $rows = array_values(array_filter($rows, fn($row) => $row->id < $params['filterlt']['id']));
        }
        $rows = array_slice($rows, $params['offset'] ?? 0, $params['limit']);
        array_push(self::$visited, ...array_column($rows, 'id'));
        if (++self::$pages === 1) {
            // A new unread chat at the head must not repeat the previous batch's oldest chat.
            array_unshift(self::$rows, (object) ['id' => 2200, 'user_status' => 0]);
        }
        return $rows;
    }
}

class ezcDbInstance {
    public static PDO $db;
    public static function get(): PDO { return self::$db; }
}
function koshopChatVariables($chat) { return $chat->vars ?? []; }
function koshopSafeProp($chat, $key, $default) { return $chat->$key ?? $default; }
function fixtureUnreadMonotonicNs(){return $GLOBALS['fixtureUnreadNs']??0;}
function koshopLoadOperatorContext($operatorId,$refresh=false,$strict=false) {
    $GLOBALS['fixtureAuthCalls']=($GLOBALS['fixtureAuthCalls']??0)+1;
    $GLOBALS['fixtureUnreadNs']=fixtureUnreadMonotonicNs()+($GLOBALS['fixtureAuthDelayNs']??0);
    return array('all_departments'=>0,'allow_open_remote'=>false,'allow_open_closed'=>!empty($GLOBALS['fixtureScopeChange'])&&$GLOBALS['fixtureAuthCalls']>1);
}
function koshopOperatorReadScopeMatches($before,$after){return $before===$after;}
function koshopFilterChatsForOperator($chats, $operatorId) { return $chats; }
function koshopGetOperatorChatBatchPage($operatorId, $beforeId = null, $limit = 500) {
    $params = array('sort' => 'id DESC', 'limit' => $limit);
    if ($beforeId !== null) $params['filterlt'] = array('id' => $beforeId);
    $rows=erLhcoreClassModelChat::getList($params);
    $GLOBALS['fixtureUnreadNs']=fixtureUnreadMonotonicNs()+($GLOBALS['fixtureBatchDelayNs']??0);
    $rawCount=count($rows);
    return ['chats'=>$rows,'rawCount'=>$rawCount,'nextBeforeId'=>$rawCount?(int)end($rows)->id:null,'hasMore'=>$rawCount===$limit];
}
function out($body) { return $body; }

$source = file_get_contents($argv[1] ?? dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
checkPlan(strpos($source, 'FORCE INDEX (chat_user_id_id)') !== false, 'MariaDB must force the measured composite-index plan.');
checkPlan(strpos($source, 'Unread composite index chat_user_id_id is missing; using legacy query') !== false,
    'Older installations must fall back safely until the LHC schema update runs.');
$countStart = strpos($source, 'function koshopUnreadCounts(');
$countEnd = strpos($source, "}\nfunction ", $countStart);
$start = strpos($source, 'if ($action === ' . "'unread')");
$end = strpos($source, 'if ($action === ' . "'conversations')", $start);
checkPlan($countStart !== false && $countEnd !== false && $start !== false && $end !== false,
    'Unread action and count helper must be present.');
eval(substr($source, $countStart, $countEnd - $countStart + 1));
$authStart=strpos($source,'function koshopUnreadOperatorContext(');
$authEnd=strpos($source,'function koshopSellerRequireCurrentReadChat(',$authStart);
checkPlan($authStart!==false&&$authEnd>$authStart,'Unread authority helpers must exist');
$classStart=strpos($source,'class KoshopIdempotencyException');
$classEnd=strpos($source,'function koshopRequireIdempotencyKey(',$classStart);
eval(substr($source,$classStart,$classEnd-$classStart));
eval(str_replace('hrtime(true)','fixtureUnreadMonotonicNs()',substr($source,$authStart,$authEnd-$authStart)));
$branch = str_replace(['        out(','if ($scopedCount !== null) out(','hrtime(true)'],['        return out(','if ($scopedCount !== null) return out(','fixtureUnreadMonotonicNs()'],substr($source,$start,$end-$start));
function fixtureTimedUnreadCounts($chats) {
    $GLOBALS['fixtureUnreadCountCalls']=($GLOBALS['fixtureUnreadCountCalls']??0)+1;
    $counts=koshopUnreadCounts($chats);
    $GLOBALS['fixtureUnreadNs']=fixtureUnreadMonotonicNs()+($GLOBALS['fixtureCountDelayNs']??0);
    return $counts;
}
function fixtureDelayedAggregate(...$args) {
    $GLOBALS['fixtureUnreadNs']=fixtureUnreadMonotonicNs()+($GLOBALS['fixtureAggregateDelayNs']??0);
    return $GLOBALS['fixtureAggregateResult']??null;
}

$db = new PDO('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
ezcDbInstance::$db = $db;
$db->exec('CREATE TABLE lh_msg (id INTEGER PRIMARY KEY, chat_id INTEGER, user_id INTEGER, time INTEGER)');
$insert = $db->prepare('INSERT INTO lh_msg VALUES (?, ?, ?, ?)');
$rows = [];
foreach (range(1101, 1) as $id) {
    $rows[] = (object) ['id' => $id, 'user_status' => 0];
    $insert->execute([10000 + $id, $id, 0, 123]);
}
// Sending a seller message sets user_status to 1 without advancing the read cursor.
$afterSend = (object) ['id' => 1300, 'user_status' => 1, 'vars' => ['koshop_seller_read_message_id' => 500]];
$legacy = (object) ['id' => 1301, 'user_status' => 1, 'vars' => ['koshop_seller_read_at' => 80]];
$noMarker = (object) ['id' => 2000, 'user_status' => 1];
foreach ([[499,1300,0,123], [501,1300,0,123], [502,1300,1,124],
          [601,1301,0,80], [602,1301,0,81], [700,2000,0,99], [800,2200,0,99]] as $row) {
    $insert->execute($row);
}
checkPlan(koshopUnreadCounts([$afterSend, $legacy, $noMarker]) === [1300 => 1, 1301 => 1],
    'The conversation count must retain cursor-based unread messages after seller sends.');
$action = 'unread';
$operatorId = 1;
erLhcoreClassModelChat::$rows = [$noMarker, $legacy, $afterSend, ...$rows];
$result = eval($branch);
checkPlan($result === ['ok' => true, 'count' => 1103],
    'Badge must agree with conversation counts for read cursors even when user_status is 1.');
checkPlan(erLhcoreClassModelChat::$visited === [2000, 1301, 1300, ...range(1101, 1)] && erLhcoreClassModelChat::$pages === 3,
    'The unread action must count each original chat once in descending batches.');
echo "PASS unread action counts both cursor types after seller sends and keeps stable pagination during a head insert.\n";

// Execute the production branch with a deterministic monotonic clock. No
// sleep and no changing the SQL/permission policy; assert work stops at the
// exact boundary and no partial count is returned.
$timedBranch=str_replace(['koshopUnreadCounts(','koshopComputeOperatorUnreadAggregate('],['fixtureTimedUnreadCounts(','fixtureDelayedAggregate('],$branch);
foreach([
    // delay aggregate, each raw batch, each count, authority, scope change
    // expected raw queries, count queries, response status
    [5_000_000_000,0,0,0,false,0,0,503],
    [0,5_000_000_000,0,0,false,1,0,503],
    [0,0,5_000_000_000,0,false,1,1,503],
    [0,0,2_500_000_000,0,false,2,2,503],
    [0,0,0,2_500_000_000,false,3,3,503],
    [0,5_000_000_000,0,0,true,1,0,403],
] as [$prior,$select,$aggregate,$auth,$scopeChanged,$expectedPages,$expectedCounts,$expectedStatus]){
    erLhcoreClassModelChat::$rows=[$noMarker,$legacy,$afterSend,...$rows];
    erLhcoreClassModelChat::$pages=0;erLhcoreClassModelChat::$visited=[];
    $GLOBALS['fixtureUnreadNs']=0;$GLOBALS['fixtureAuthCalls']=0;$GLOBALS['fixtureUnreadCountCalls']=0;
    $GLOBALS['fixtureAggregateDelayNs']=$prior;$GLOBALS['fixtureBatchDelayNs']=$select;
    $GLOBALS['fixtureCountDelayNs']=$aggregate;$GLOBALS['fixtureAuthDelayNs']=$auth;$GLOBALS['fixtureScopeChange']=$scopeChanged;
    $response=null;$status=200;
    try{$response=eval($timedBranch);}catch(KoshopIdempotencyException $e){$status=$e->httpStatus;}
    checkPlan($status===$expectedStatus&&$response===null,'Expired fallback must abort without acknowledging partial/zero count: '.json_encode([$prior,$select,$aggregate,$auth,$scopeChanged,$status,$response]));
    checkPlan(erLhcoreClassModelChat::$pages===$expectedPages&&$GLOBALS['fixtureUnreadCountCalls']===$expectedCounts,'Expired fallback must stop launching raw/count queries');
}
foreach(['fixtureUnreadNs','fixtureAuthCalls','fixtureUnreadCountCalls','fixtureAggregateDelayNs','fixtureBatchDelayNs','fixtureCountDelayNs','fixtureAuthDelayNs','fixtureScopeChange'] as $key)unset($GLOBALS[$key]);
erLhcoreClassModelChat::$rows=[$noMarker,$legacy,$afterSend,...$rows];
erLhcoreClassModelChat::$pages=0;erLhcoreClassModelChat::$visited=[];
checkPlan(eval($timedBranch)===['ok'=>true,'count'=>1103]&&erLhcoreClassModelChat::$pages===3,'Fast exact fallback still succeeds after an unavailable attempt');
erLhcoreClassModelChat::$pages=0;
$GLOBALS['fixtureAggregateResult']=123;$GLOBALS['fixtureAggregateDelayNs']=6_000_000_000;
checkPlan(eval($timedBranch)===['ok'=>true,'count'=>123]&&erLhcoreClassModelChat::$pages===0,
    'The cooperative legacy deadline does not change valid optimized aggregate behavior');
unset($GLOBALS['fixtureAggregateResult'],$GLOBALS['fixtureAggregateDelayNs'],$GLOBALS['fixtureUnreadNs'],$GLOBALS['fixtureAuthCalls']);
echo "PASS legacy unread fallback monotonic deadline, no partial success, current authority and exact retry.\n";

class UnreadPlanMysqlFixture extends PDO {
    public int $optimizedAttempts = 0;
    public int $legacyAttempts = 0;

    public function __construct(private PDO $sqlite, private bool $hasCompositeIndex) {}

    public function getAttribute(int $attribute): mixed {
        return $attribute === PDO::ATTR_DRIVER_NAME ? 'mysql' : $this->sqlite->getAttribute($attribute);
    }

    public function prepare(string $query, array $options = []): PDOStatement|false {
        if (str_contains($query, 'lh_koshop_unread_cache')) {
            return $this->sqlite->prepare($query, $options);
        }
        $hint = ' FORCE INDEX (chat_user_id_id)';
        if (str_contains($query, $hint)) {
            ++$this->optimizedAttempts;
            if (!$this->hasCompositeIndex) {
                $e = new PDOException('Missing composite index');
                $e->errorInfo = ['42000', 1176, 'Missing composite index'];
                throw $e;
            }
            $query = str_replace($hint, '', $query);
        } else {
            ++$this->legacyAttempts;
        }
        return $this->sqlite->prepare($query, $options);
    }
}

$legacyMysql = new UnreadPlanMysqlFixture($db, false);
ezcDbInstance::$db = $legacyMysql;
foreach ([$afterSend, $legacy, $rows[0]] as $chat) {
    checkPlan(koshopUnreadCounts([$chat]) === [$chat->id => 1], 'Each fallback batch must preserve its unread count.');
}
checkPlan($legacyMysql->optimizedAttempts === 1 && $legacyMysql->legacyAttempts === 3,
    'A missing composite index must be tried only once across batches on the same connection.');

$migratedMysql = new UnreadPlanMysqlFixture($db, true);
ezcDbInstance::$db = $migratedMysql;
checkPlan(koshopUnreadCounts([$afterSend]) === [1300 => 1],
    'A different connection must retain the optimized result.');
checkPlan($migratedMysql->optimizedAttempts === 1 && $migratedMysql->legacyAttempts === 0,
    'The missing-index result must not disable the optimized plan on a different connection.');
echo "PASS unread index fallback probes once for repeated batches and retains the optimized plan for a migrated connection.\n";

class UnreadScalarFaultDb extends PDO{
    public function __construct(private PDO $sqlite,private ?string $sql){}
    public function query(string $query,?int $fetchMode=null,mixed ...$fetchModeArgs):PDOStatement|false{
        return $this->sql===null?false:$this->sqlite->query($this->sql);
    }
}
foreach(['SELECT 0 WHERE 1=0','SELECT NULL',"SELECT 'invalid'","SELECT '-1'","SELECT '1.5'","SELECT '18446744073709551616'",null] as $sql){
    $failed=false;
    try{koshopComputeUnreadAggregate(new UnreadScalarFaultDb($db,$sql));}
    catch(RuntimeException $e){$failed=true;}
    checkPlan($failed,'Missing or invalid aggregate cannot publish zero unread');
}
foreach(['SELECT 0'=>0,"SELECT '42'"=>42] as $sql=>$expected)
    checkPlan(koshopComputeUnreadAggregate(new UnreadScalarFaultDb($db,$sql))===$expected,'Verified integer aggregate remains valid');

class UnreadBatchFaultDb extends PDO{
    public string $fault='';
    public function __construct(){
        parent::__construct('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[UnreadBatchFaultStatement::class,[$this]]);
    }
    public function prepare(string $query,array $options=[]):PDOStatement|false{
        if($this->fault==='prepare-false'&&str_starts_with($query,'SELECT chat_id, COUNT(*)'))return false;
        return parent::prepare($query,$options);
    }
}
class UnreadBatchFaultStatement extends PDOStatement{
    protected function __construct(private UnreadBatchFaultDb $db){}
    private function targeted():bool{return str_starts_with($this->queryString,'SELECT chat_id, COUNT(*)');}
    public function execute(?array $params=null):bool{
        if($this->targeted()&&$this->db->fault==='execute-false')return false;
        return parent::execute($params);
    }
    public function fetchAll(int $mode=PDO::FETCH_DEFAULT,mixed ...$args):array{
        if($this->targeted()&&$this->db->fault==='fetch-error')return [];
        return parent::fetchAll($mode,...$args);
    }
    public function errorCode():?string{
        if($this->targeted()&&$this->db->fault==='fetch-error')return 'HY000';
        return parent::errorCode();
    }
}
$batchDb=new UnreadBatchFaultDb();ezcDbInstance::$db=$batchDb;
$batchDb->exec('CREATE TABLE lh_msg(id INTEGER PRIMARY KEY,chat_id INTEGER,user_id INTEGER,time INTEGER)');
$batchDb->exec('INSERT INTO lh_msg VALUES(101,7,0,100)');
$chat=(object)['id'=>7,'user_status'=>0];
foreach(['execute-false','fetch-error','prepare-false'] as $fault){
    $batchDb->fault=$fault;$failed=false;
    try{koshopUnreadCounts([$chat]);}catch(RuntimeException $e){$failed=true;}
    checkPlan($failed,'Failed unread fallback must not be returned as zero count: '.$fault);
}
$batchDb->fault='';
checkPlan(koshopUnreadCounts([$chat])===[7=>1],'Verified fallback still returns actual unread count');
checkPlan(koshopUnreadCounts([(object)['id'=>8,'user_status'=>0]])===[],'Verified no unread messages remains an empty count');
echo "PASS aggregate and fallback distinguish unavailable query from genuine zero unread.\n";


// Deterministic race at the lock acquisition boundary in the actual cache
// function. SQLite models the current cache row; the scope is deliberately
// synthetic and does not pretend to be a MariaDB lock timing measurement.
class UnreadLockSnapshotFixture extends PDO {
    private PDO $inner;
    public function __construct(private string $mode) {
        $this->inner=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->inner->exec('CREATE TABLE lh_koshop_unread_cache(id INTEGER PRIMARY KEY,unread_count TEXT,refreshed_at INTEGER,generation INTEGER)');
        $this->inner->exec("INSERT INTO lh_koshop_unread_cache VALUES(1,'42',97,1)");
    }
    public function getAttribute(int $attribute):mixed {
        return $attribute===PDO::ATTR_DRIVER_NAME?'mysql':$this->inner->getAttribute($attribute);
    }
    public function prepare(string $query,array $options=[]):PDOStatement|false {
        if(str_starts_with($query,'SELECT GET_LOCK')){
            if($this->mode==='invalidated')
                $this->inner->exec('UPDATE lh_koshop_unread_cache SET refreshed_at=0,generation=2 WHERE id=1');
            if($this->mode==='refreshed')
                $this->inner->exec("UPDATE lh_koshop_unread_cache SET unread_count='41',refreshed_at=100,generation=2 WHERE id=1");
            if($this->mode==='bad-count')
                $this->inner->exec("UPDATE lh_koshop_unread_cache SET unread_count='-1' WHERE id=1");
            return $this->inner->prepare('SELECT (? IS NULL) AND (? IS NULL)');
        }
        return $this->inner->prepare($query,$options);
    }
}
foreach(['unchanged'=>42,'invalidated'=>null,'refreshed'=>41,'bad-count'=>null] as $mode=>$expected){
    $stats=[];
    $value=koshopGetCachedUnreadTotal(new UnreadLockSnapshotFixture($mode),100,0,$stats);
    checkPlan($value===$expected,'Lock-failure fallback must read current generation/cache row: '.$mode);
    checkPlan($stats['query_count']===3,'Lock-failure fallback must re-read exactly once');
    checkPlan($stats['stale_fallback']===($mode==='unchanged'),'Only a valid current stale row may be reported as stale fallback');
}
echo "PASS unread lock fallback re-reads current generation, rejects invalidated or malformed snapshots.\n";
