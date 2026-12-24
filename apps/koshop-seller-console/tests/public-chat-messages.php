<?php
ob_start();
require_once dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/message-page-request.php';
require_once dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-idempotency.php';
class CapturedPublicMessagePage extends Exception {}
class erLhcoreClassModelmsg {
    public static array $rows = [];
    public static int $queries=0;
    public static $afterQuery=null;
    public static function getList(array $query): array {
        self::$queries++;
        $rows = array_values(array_filter(self::$rows, function($row) use ($query) {
            if (isset($query['filter']['chat_id']) && (int)$row->chat_id !== (int)$query['filter']['chat_id']) return false;
            if (isset($query['filterlt']['id']) && (int)$row->id >= (int)$query['filterlt']['id']) return false;
            if (isset($query['filtergt']['id']) && (int)$row->id <= (int)$query['filtergt']['id']) return false;
            return true;
        }));
        $descending = str_contains($query['sort'] ?? 'id ASC', 'DESC');
        usort($rows, fn($a, $b) => $descending ? $b->id <=> $a->id : $a->id <=> $b->id);
        $result=array_slice($rows, 0, (int)$query['limit']);
        if(self::$afterQuery!==null)(self::$afterQuery)();
        return $result;
    }
}
function enforcePublicLimit(...$args): void {}
function markBuyerRead($chat, $visibleMessageId, $sessionHash='fixture-current'): void {
    global $buyerReadCursor;
    if(!empty($GLOBALS['actualBuyerRead']))realMarkBuyerRead($chat,$visibleMessageId,$sessionHash);
    $buyerReadCursor = (int)$visibleMessageId;
}
function koshopPublicRefreshReadSnapshot($chat,$sessionHash):void {
    if(!empty($GLOBALS['actualBuyerRead']))realRefreshBuyerReadSnapshot($chat,$sessionHash);
}
function messageItem($message, $chat): array {
    return array('id' => (int)$message->id, 'chatId' => (int)$message->chat_id);
}
function pout($payload, $status = 200): never {
    throw new CapturedPublicMessagePage(json_encode(array('payload' => $payload, 'status' => $status), JSON_THROW_ON_ERROR));
}
function publicMessageCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$source = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php');
$start = strpos($source, 'if($action===\'messages\'){');
$end = strpos($source, "\ncatch(Throwable", $start);
publicMessageCheck($start !== false && $end !== false, 'Could not locate public messages endpoint.');
$branch = rtrim(substr($source, $start, $end - $start));
if (substr($branch, -1) === '}') $branch = substr($branch, 0, -1); // Remove the surrounding try block close.

for ($i = 1; $i <= 205; $i++) {
    erLhcoreClassModelmsg::$rows[] = (object) array('id' => $i, 'chat_id' => 7);
}
erLhcoreClassModelmsg::$rows[] = (object) array('id' => 500, 'chat_id' => 8);

function runPublicMessagePage(string $branch, array $query, string $method = 'GET'): array {
    global $buyerReadCursor;
    $action = 'messages';
    $id = 7;
    $c = (object) array('id' => 7);
    $sessionRateKey = 'fixture-session';
    $hash='fixture-current';
    $_GET = $query;
    $_SERVER['REQUEST_METHOD'] = $method;
    $buyerReadCursor = 0;
    try {
        eval($branch);
    } catch (CapturedPublicMessagePage $response) {
        return json_decode($response->getMessage(), true, flags: JSON_THROW_ON_ERROR) + array('readCursor' => $buyerReadCursor);
    }catch(KoshopPublicIdempotencyException $e){
        return ['payload'=>['ok'=>false],'status'=>$e->httpStatus,'readCursor'=>$buyerReadCursor];
    }
    throw new RuntimeException('Public messages endpoint did not return a response.');
}

$latest = runPublicMessagePage($branch, array('limit' => 50));
$latestIds = array_column($latest['payload']['items'], 'id');
publicMessageCheck($latest['status'] === 200 && $latestIds === range(156, 205), 'Initial buyer load must return only the latest 50 messages.');
publicMessageCheck($latest['payload']['pagination']['hasOlder'] === true && $latest['payload']['pagination']['nextBeforeId'] === 156,
    'Initial buyer load must expose a stable older-page cursor.');
publicMessageCheck($latest['readCursor'] === 205, 'Buyer read state must advance only through the latest message returned.');

$older = runPublicMessagePage($branch, array('before_id' => 156, 'limit' => 50));
publicMessageCheck(array_column($older['payload']['items'], 'id') === range(106, 155), 'Older buyer history must be returned without overlap.');
publicMessageCheck($older['payload']['pagination']['hasOlder'] === true && $older['readCursor'] === 0,
    'Older-history reads must not move the buyer read cursor backwards.');

$incremental = runPublicMessagePage($branch, array('after_id' => 205, 'limit' => 100));
publicMessageCheck($incremental['payload']['items'] === array() && $incremental['payload']['pagination']['hasMore'] === false,
    'An unchanged buyer poll must return no messages.');
erLhcoreClassModelmsg::$rows[] = (object) array('id' => 206, 'chat_id' => 7);
erLhcoreClassModelmsg::$rows[] = (object) array('id' => 207, 'chat_id' => 7);
$incremental = runPublicMessagePage($branch, array('after_id' => 205, 'limit' => 100));
publicMessageCheck(array_column($incremental['payload']['items'], 'id') === array(206, 207), 'Incremental buyer polling must return only newer messages.');
publicMessageCheck($incremental['readCursor'] === 207 && $incremental['payload']['pagination']['nextAfterId'] === 207,
    'Incremental polling must advance the buyer read cursor and message ID cursor together.');

$invalid = runPublicMessagePage($branch, array('before_id' => 20, 'after_id' => 10));
publicMessageCheck($invalid['status'] === 400, 'Conflicting public history cursors must be rejected.');
$post = runPublicMessagePage($branch, array(), 'POST');
publicMessageCheck($post['status'] === 405, 'Public message history must be read-only GET.');

echo "PASS public message history: bounded initial page, older cursor, incremental polling, and monotonic read state.\\n";


/* Execute the real read-cursor function on a synthetic SQLite conversation,
 * separate from the endpoint's pagination spy above. */
class BuyerReadFixtureDb extends PDO {
    public bool $interleave = false;
    public bool $caseOnly = false;
    public bool $rotateHash = false;
    public function prepare(string $query, array $options = []): PDOStatement|false {
        if ($this->rotateHash && str_starts_with($query, 'UPDATE lh_chat SET chat_variables')) {
            $this->rotateHash=false;
            parent::prepare('UPDATE lh_chat SET hash=? WHERE id=7')->execute(['FIXTURE-CURRENT']);
        }
        if ($this->interleave && str_starts_with($query, 'UPDATE lh_chat SET chat_variables')) {
            $this->interleave = false;
            $current = json_decode($this->query('SELECT chat_variables FROM lh_chat WHERE id=7')->fetchColumn(), true);
            if ($this->caseOnly) {
                $current['label'] = 'keep';
            } else {
                $current['koshop_seller_read_message_id'] = 88;
                $current['koshop_starred'] = true;
            }
            $write = parent::prepare('UPDATE lh_chat SET chat_variables=? WHERE id=7');
            $write->execute([json_encode($current)]);
        }
        return parent::prepare($query, $options);
    }
}
class ezcDbInstance {
    public static PDO $db;
    public static function get(): PDO { return self::$db; }
}
function safe($c,$name,$default='') { return $c->$name ?? $default; }
function vars($c) { return json_decode((string)$c->chat_variables, true) ?: []; }
function savevars($c,$v) {
    $c->chat_variables=json_encode($v);
    $write=ezcDbInstance::get()->prepare('UPDATE lh_chat SET chat_variables=? WHERE id=?');
    $write->execute([$c->chat_variables,$c->id]);
}
$functionStart = strpos($source, 'function markBuyerRead(');
$functionEnd = strpos($source, 'function readstate(', $functionStart);
publicMessageCheck($functionStart !== false && $functionEnd !== false, 'Could not locate actual buyer read cursor function.');
eval(str_replace(['function markBuyerRead(','function koshopPublicRefreshReadSnapshot('], ['function realMarkBuyerRead(','function realRefreshBuyerReadSnapshot('], substr($source,$functionStart,$functionEnd-$functionStart)));
function runBuyerReadStorageFixture(BuyerReadFixtureDb $db): void {
    ezcDbInstance::$db=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $db->exec($driver==='mysql'?'CREATE TEMPORARY TABLE lh_chat (id INTEGER PRIMARY KEY, hash VARCHAR(40) COLLATE utf8mb4_unicode_ci NOT NULL, chat_variables LONGTEXT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4':'CREATE TABLE lh_chat (id INTEGER PRIMARY KEY, hash TEXT COLLATE NOCASE NOT NULL, chat_variables TEXT)');
    $seed=$db->prepare('INSERT INTO lh_chat VALUES(?,?,?)');
    $seed->execute([7,'fixture-current',json_encode(['koshop_buyer_read_message_id'=>20,'koshop_seller_read_message_id'=>77,'label'=>'保留'])]);
    $stale=(object)['id'=>7,'chat_variables'=>json_encode(['koshop_buyer_read_message_id'=>10,'koshop_seller_read_message_id'=>50])];
    $stored=static function() use ($db) { return json_decode($db->query('SELECT chat_variables FROM lh_chat WHERE id=7')->fetchColumn(),true); };
    realMarkBuyerRead($stale,15,'fixture-current');
    publicMessageCheck($stored()['koshop_buyer_read_message_id']===20&&$stored()['koshop_seller_read_message_id']===77&&$stored()['label']==='保留',
        'A delayed buyer page must not regress the newer cursor or erase unrelated chat variables.');
    $stale->chat_variables=json_encode(['koshop_buyer_read_message_id'=>10,'koshop_seller_read_message_id'=>50]);
    $db->interleave=true;
    realMarkBuyerRead($stale,25,'fixture-current');
    $new=$stored();
    publicMessageCheck($new['koshop_buyer_read_message_id']===25&&$new['koshop_seller_read_message_id']===88&&$new['koshop_starred']===true&&$new['label']==='保留',
        'Buyer cursor update must retry a concurrent variable change and preserve both writers.');
    publicMessageCheck(json_decode($stale->chat_variables,true)===$new,'In-memory response must reflect the actually persisted cursor.');
    $update=$db->prepare('UPDATE lh_chat SET chat_variables=? WHERE id=7');
    $new['label']='Keep';
    $update->execute([json_encode($new)]);
    $db->caseOnly=true;
    $db->interleave=true;
    realMarkBuyerRead($stale,26,'fixture-current');
    publicMessageCheck($stored()['label']==='keep' && $stored()['koshop_buyer_read_message_id']===26,
        'Exact-byte guard must retain case-only metadata updates under case-insensitive SQL collation.');
    $update->execute([null]);
    realMarkBuyerRead($stale,30,'fixture-current');
    publicMessageCheck($stored()['koshop_buyer_read_message_id']===30,'Null legacy variables permit the first cursor.');
    $update->execute(['{malformed']);
    try { realMarkBuyerRead($stale,35,'fixture-current'); publicMessageCheck(false,'Malformed stored JSON must not be overwritten.'); }
    catch (RuntimeException $error) { publicMessageCheck($db->query('SELECT chat_variables FROM lh_chat WHERE id=7')->fetchColumn()==='{malformed','Invalid variables must be preserved.'); }
    $update->execute([json_encode(['koshop_buyer_read_message_id'=>30,'label'=>'keep'])]);
    $db->rotateHash=true;
    try{realMarkBuyerRead($stale,40,'fixture-current');publicMessageCheck(false,'Rotated hash must not advance read marker');}
    catch(KoshopPublicIdempotencyException $e){publicMessageCheck($e->httpStatus===403,'Exact session rotation during CAS denies old read');}
    publicMessageCheck($stored()['koshop_buyer_read_message_id']===30,'Case-only token rotation must preserve current cursor even on case-insensitive DB');
    $db->prepare('UPDATE lh_chat SET hash=? WHERE id=7')->execute(['fixture-current']);
    // Simulate rotation after ORM has materialized the rows, before any
    // response can escape. Both new and older/empty pages must fail closed.
    $GLOBALS['actualBuyerRead']=true;
    try{
        foreach([['limit'=>'50'],['before_id'=>'156','limit'=>'50'],['after_id'=>'207','limit'=>'50']] as $query){
            $db->prepare('UPDATE lh_chat SET hash=? WHERE id=7')->execute(['fixture-current']);
            erLhcoreClassModelmsg::$afterQuery=static function()use($db){$db->prepare('UPDATE lh_chat SET hash=? WHERE id=7')->execute(['rotated-fixture']);};
            $page=runPublicMessagePage($GLOBALS['branch'],$query);
            publicMessageCheck($page['status']===403&&!isset($page['payload']['items'])&&$page['readCursor']===0,'Rotated public session cannot receive old or new page, even if ORM query finished');
            publicMessageCheck($stored()['koshop_buyer_read_message_id']===30,'Revoked request cannot alter read cursor');
            erLhcoreClassModelmsg::$afterQuery=null;
        }
        $db->prepare('UPDATE lh_chat SET hash=? WHERE id=7')->execute(['fixture-current']);
        $valid=runPublicMessagePage($GLOBALS['branch'],['limit'=>'50']);
        publicMessageCheck($valid['status']===200&&$valid['readCursor']===207&&$stored()['koshop_buyer_read_message_id']===207,'Authorized current page advances only through returned message');
    }finally{erLhcoreClassModelmsg::$afterQuery=null;$GLOBALS['actualBuyerRead']=false;}
    echo 'PASS buyer session rotation during cursor CAS and post-query page authorization ('.$driver.").\n";
}

runBuyerReadStorageFixture(new BuyerReadFixtureDb('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]));
// Explicit CI-only opt-in; use a connection-scoped temporary table on the
// disposable workflow service. Never target a user-provided database.
if (getenv('KOSHOP_TEST_BUYER_READ_MYSQL') === '1') {
    runBuyerReadStorageFixture(new BuyerReadFixtureDb('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[
        PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION, PDO::ATTR_EMULATE_PREPARES=>false,
    ]));
    echo "PASS buyer read cursor MariaDB fixture.\n";
}
echo "PASS buyer read cursor storage: monotonic stale pages, exact-byte compare, conflict retry, legacy and invalid JSON.\n";


// Exercise the actual seller and buyer route blocks with the same fixture.
$sellerSource=file_get_contents(dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$sellerStart=strpos($sellerSource,"if (\$action === 'messages') {");
$sellerEnd=strpos($sellerSource,"if (\$action === 'read') {",$sellerStart);
publicMessageCheck($sellerStart!==false&&$sellerEnd!==false,'Seller history route present');
$sellerBranch=substr($sellerSource,$sellerStart,$sellerEnd-$sellerStart);
function koshopSellerRequireCurrentReadChat($id,$operatorId){return (object)['id'=>$id];}
function koshopMessageItem($message,$chat): array { return messageItem($message,$chat); }
function out($payload,$status=null): never {
    $status=$status??http_response_code();
    throw new CapturedPublicMessagePage(json_encode(['payload'=>$payload,'status'=>$status],JSON_THROW_ON_ERROR));
}
function runSellerMessagePage($branch,$query){
    $action='messages';$id=7;$operatorId=1;$c=(object)['id'=>7];
    $_GET=$query;$_SERVER['REQUEST_METHOD']='GET';http_response_code(200);
    try{eval($branch);}catch(CapturedPublicMessagePage $r){return json_decode($r->getMessage(),true,flags:JSON_THROW_ON_ERROR);}
    throw new RuntimeException('No seller page response');
}
foreach([
    ['after_id'=>'1e2'],['after_id'=>'10x'],['after_id'=>['1']],['after_id'=>null],['after_id'=>'01'],['after_id'=>-1],
    ['after_id'=>' 20'],['after_id'=>"2\n"],['after_id'=>(string)PHP_INT_MAX.'0'],
    ['before_id'=>'0'],['before_id'=>'1.5'],['before_id'=>false],['limit'=>[]],['limit'=>'1e2'],['limit'=>'bad'],
] as $malformed){
    $queries=erLhcoreClassModelmsg::$queries;
    $buyer=runPublicMessagePage($branch,$malformed);
    $seller=runSellerMessagePage($sellerBranch,$malformed);
    publicMessageCheck($buyer['status']===400&&$seller['status']===400,'Malformed history ID or size must be rejected by both actual routes');
    publicMessageCheck(erLhcoreClassModelmsg::$queries===$queries&&$buyer['readCursor']===0,'Malformed cursor may not query or mark buyer read');
}
foreach([['after_id'=>'0','limit'=>'150'],['before_id'=>'156','limit'=>'50'],['after_id'=>'','before_id'=>'','limit'=>'50']] as $valid){
    $buyer=runPublicMessagePage($branch,$valid);$seller=runSellerMessagePage($sellerBranch,$valid);
    publicMessageCheck($buyer['status']===200&&$seller['status']===200,'Canonical ID and bounded size preserved');
    publicMessageCheck(array_column($seller['payload']['items'],'id')===array_column($buyer['payload']['items'],'id'),'Buyer/seller exact history boundaries remain aligned');
}
echo "PASS shared strict message page query on actual buyer/seller routes; malformed cursors never fetch or mark read.\n";
