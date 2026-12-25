<?php
class CapturedOutput extends Exception {}
class erLhcoreClassModelChat {
    public static array $rows = [];
    public static int $queries = 0;
    public static $afterQuery=null;
    public static function getList(array $query): array {
        self::$queries++;
        $rows=self::matching($query);
        usort($rows, ($query['sort']??'')==='id DESC' ? fn($a,$b)=>$b->id<=>$a->id : fn($a,$b)=>[$b->last_msg_id,$b->id]<=>[$a->last_msg_id,$a->id]);
        $selected=array_slice($rows,0,$query['limit']);
        if(self::$afterQuery!==null)(self::$afterQuery)();
        return $selected;
    }
    public static function getCount(array $query): int { return count(self::matching($query)); }
    private static function matching(array $query): array {
        return array_values(array_filter(self::$rows, fn($r)=>
            (!isset($query['filter']['status']) || $query['filter']['status']===$r->status) &&
            (!isset($query['filterlt']['status']) || $r->status<$query['filterlt']['status']) &&
            (!isset($query['filterlt']['id']) || $r->id<$query['filterlt']['id']) &&
            (!isset($query['filterin']['id']) || in_array($r->id,$query['filterin']['id'],true))));
    }
}
function chatItem($c,$last=null,$unreadCount=0): array { return ['id'=>$c->id,'lastMessageTime'=>$c->latestMessageTime,'unreadCount'=>$unreadCount,'status'=>$c->status===2?'closed':'active','isOnline'=>$c->status!==2,'lastMessage'=>$c->lastMessage??'短消息']; }
function koshopChatItems($chats): array { return array_map(fn($chat)=>chatItem($chat),$chats); }
class erLhcoreClassModelUser {
    public static bool $fault=false;
    public static function fetch($id,$cache=true,$throwException=false) {
        if(self::$fault){if($throwException)throw new RuntimeException('synthetic role storage unavailable');return false;}
        if(!in_array($id,[1,2,3,4],true))return null;
        return new class($id) {
            public int $disabled=0,$cache_version=1,$all_departments;
            public function __construct(public int $id){$this->all_departments=$id===1?1:0;}
            public function hasAccessTo($module,$permission){return $this->id===1||($this->id===4&&$permission==='allowopenclosedchats');}
        };
    }
}
class erLhcoreClassUserDep {
    public static function getUserDepartaments($id,$version){return in_array($id,[2,4],true)?[5]:[];}
    public static function getUserReadDepartments($id,$version){return [];}
}
class ezcDbInstance {public static $connection; public static function get(){return self::$connection;}}
function out($payload,$status=200): never { throw new CapturedOutput(json_encode(['status'=>$status,'payload'=>$payload],JSON_THROW_ON_ERROR)); }
function check($ok,string $why): void { if(!$ok) throw new RuntimeException($why); }
function runPage(string $source,int $page,string $filter='online',bool $poll=false,int $pageSize=30,int $operatorId=1,string $keyword=''): array {
    $action='conversations';
    $_GET=['page'=>$page,'pageSize'=>$pageSize,'filter'=>$filter];
    if($poll) $_GET['poll']='1';
    if($keyword!=='')$_GET['keyword']=$keyword;
    try { eval($source); } catch(CapturedOutput $e) { return json_decode($e->getMessage(),true,flags:JSON_THROW_ON_ERROR)['payload']; }
    throw new RuntimeException('No conversations response.');
}
$source=file_get_contents($argv[1] ?? __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
require_once dirname($argv[1] ?? __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php').'/operator-access.php';
require_once dirname($argv[1] ?? __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php').'/conversation-filters.php';
require_once dirname($argv[1] ?? __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php').'/message-page-request.php';
$a=strpos($source, "    if (\$action === 'conversations') {");
$b=strpos($source, '$c = koshopSellerRequireCurrentReadChat($id,$operatorId);', $a);
check($a!==false && $b!==false,'Could not find endpoint branch');
$source=substr($source,$a,$b-$a);
for($i=1;$i<=201;$i++) erLhcoreClassModelChat::$rows[]=(object)['id'=>$i,'time'=>$i,'last_msg_id'=>$i===71?9999:$i,'latestMessageTime'=>$i===71?999:$i,'status'=>$i<=70?2:1,'user_id'=>0,'dep_id'=>0];

function loadPureLiveFixtureDb():void{
    $db=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    ezcDbInstance::$connection=$db;
    $db->exec('CREATE TABLE lh_userdep(id INTEGER PRIMARY KEY,user_id INTEGER,dep_id INTEGER,ro INTEGER)');
    $db->exec('CREATE TABLE lh_chat(id INTEGER PRIMARY KEY,user_id INTEGER,dep_id INTEGER,status INTEGER,last_msg_id INTEGER)');
    $insert=$db->prepare('INSERT INTO lh_chat VALUES(?,?,?,?,?)');
    foreach(erLhcoreClassModelChat::$rows as $row)$insert->execute([$row->id,$row->user_id,$row->dep_id,$row->status,$row->last_msg_id]);
}
loadPureLiveFixtureDb();
$latest=runPage($source,1);
check(($latest['items'][0]['id']??null)===71,'An older conversation with a new message must remain inside the latest-activity candidate window.');
$closed=runPage($source,3,'closed');
$p=$closed['pagination'];
check($p['total']===70,'Closed total must use the list filter, not all chats');
check($p['availableTotal']===70 && $p['truncated']===false && count($closed['items'])===10,'Closed list is fully pageable');
$all=runPage($source,2);
$p=$all['pagination'];
check($p['total']===131 && $p['availableTotal']===100 && $p['truncated']===true && count($all['items'])===30,'Open total and initially available range must be distinct');
$later=runPage($source,5);
check($later['pagination']['candidateLimit']===150 && $later['pagination']['availableTotal']===131
    && $later['pagination']['truncated']===false && count($later['items'])===11,'Requested depth expands the bounded scan');
check(runPage($source,6)['items']===[],'Beyond the matching range must be empty');
$expanded=runPage($source,1,'online',false,200);
check(count($expanded['items'])===131&&$expanded['pagination']['pageSize']===200&&$expanded['pagination']['candidateLimit']===200,
    'Explicit UI expansion to 200 must return all 131 authorized items');
$poll=runPage($source,1,'online',true,500);
check(count($poll['items'])===100&&$poll['pagination']['pageSize']===100&&$poll['pagination']['candidateLimit']===100,
    'Background poll remains at 100 even when caller requests 500');
$full=runPage($source,1,'online',false,9999);
check(count($full['items'])===131&&$full['pagination']['pageSize']===500&&$full['pagination']['candidateLimit']===500,
    'Explicit expansion has a hard 500-row cap');
echo "PASS exact endpoint branch: filtered count 70; open total 131, initial 100-candidate cap flagged; later pages expand the bounded scan.\n";

foreach ([['page'=>'1.5'],['page'=>'1e2'],['page'=>['1']],['page'=>null],['page'=>'01'],
    ['page'=>501],['page'=>PHP_INT_MAX],['pageSize'=>'30.1'],['pageSize'=>['30']],['poll'=>['1']],['filter'=>['online']]] as $invalid) {
    $action='conversations';$operatorId=1;$_GET=array_replace(['page'=>1,'pageSize'=>30,'filter'=>'online'],$invalid);
    erLhcoreClassModelChat::$queries=0;
    try {eval($source);throw new RuntimeException('Expected query rejection');}
    catch(CapturedOutput $e){$response=json_decode($e->getMessage(),true,flags:JSON_THROW_ON_ERROR);}
    check($response['status']===400&&erLhcoreClassModelChat::$queries===0,'Malformed live query must fail before ORM: '.json_encode($invalid));
}
check(runPage($source,500,'online',false,1)['items']===[],'Canonical bounded page 500 remains supported');
echo "PASS live inbox page validation and bounded offset before ORM.\n";



function runLivePageDetailed(string $source,int $operatorId,array $params=[]):array{
    $action='conversations';
    $_GET=array_replace(['page'=>1,'pageSize'=>100,'filter'=>'online','poll'=>'1'],$params);
    try{eval($source);}
    catch(CapturedOutput $e){return json_decode($e->getMessage(),true,flags:JSON_THROW_ON_ERROR);}
    throw new RuntimeException('No live page response');
}
function runScopedHistoryPage(string $source,int $operatorId,array $params=[]):array{
    $action='conversations';
    $_GET=array_replace(['history'=>'1','pageSize'=>50,'filter'=>'all'],$params);
    try{eval($source);}
    catch(CapturedOutput $e){return json_decode($e->getMessage(),true,flags:JSON_THROW_ON_ERROR);}
    throw new RuntimeException('No scoped history response');
}
function verifyScopedLiveWindow(PDO $db,string $source){
    ezcDbInstance::$connection=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $db->exec('CREATE TEMPORARY TABLE lh_chat (id INTEGER PRIMARY KEY,user_id INTEGER,dep_id INTEGER,status INTEGER,last_msg_id INTEGER)'.($driver==='mysql'?' ENGINE=InnoDB':''));
    $db->exec('CREATE TEMPORARY TABLE lh_userdep (id INTEGER PRIMARY KEY,user_id INTEGER,dep_id INTEGER,ro INTEGER)'.($driver==='mysql'?' ENGINE=InnoDB':''));
    $db->exec('INSERT INTO lh_userdep VALUES(1,2,5,0),(2,4,5,0)');
    $insert=$db->prepare('INSERT INTO lh_chat VALUES(?,?,?,?,?)');
    erLhcoreClassModelChat::$rows=[];
    // More than 500 higher-activity unrelated chats, including closed
    // chats. Authorized open chats are older and must still poll/page.
    for($i=1;$i<=700;$i++){
        $status=($i<=7||$i>650)?2:1;
        $dep=$i<=37?5:9;
        $insert->execute([$i,0,$dep,$status,$i]);
        erLhcoreClassModelChat::$rows[]=(object)['id'=>$i,'last_msg_id'=>$i,'latestMessageTime'=>$i,'status'=>$status,'user_id'=>0,'dep_id'=>$dep];
    }
    $r=runPage($source,1,'online',true,100,2);
    check(array_column($r['items'],'id')===range(37,8),'Newest unrelated chats must not starve authorized live poll');
    check($r['pagination']['total']===30&&$r['pagination']['availableTotal']===30&&$r['pagination']['truncated']===false,'Restricted metadata describes only authorized candidates');
    $r=runPage($source,2,'online',false,10,2);
    check(array_column($r['items'],'id')===range(27,18),'Restricted expanded live page is complete');
    erLhcoreClassModelChat::$queries=0;
    $r=runPage($source,1,'online',true,100,3);
    check($r['items']===[]&&$r['pagination']['total']===0&&$r['pagination']['truncated']===false&&erLhcoreClassModelChat::$queries===0,'Empty authorized window must not query the native ORM or expose global truncation');
    $r=runPage($source,1,'closed',false,100,4);
    check(array_column($r['items'],'id')===range(7,1),'Closed permission selects older authorized closed conversations');
    $r=runPage($source,1,'closed',false,100,2);
    check($r['items']===[]&&$r['pagination']['total']===0,'No closed access remains denied');

    // Authorization must be applied before scanning history, not to a
    // global 500-record scan that may disclose unrelated metadata.
    $h=runScopedHistoryPage($source,2,['pageSize'=>10]);
    check($h['status']===200&&array_column($h['payload']['items'],'id')===range(37,28),'History first page must access older authorized rows without traversing >500 unrelated chats');
    $p=$h['payload']['pagination'];
    check($p['scanned']<=30&&$p['nextBeforeId']===28&&$p['hasMore']===true,'Restricted history cursor and scan metadata must only reflect scoped candidates');
    $h=runScopedHistoryPage($source,2,['pageSize'=>50,'before_id'=>28]);
    check(array_column($h['payload']['items'],'id')===range(27,8)&&$h['payload']['pagination']['hasMore']===false,'Scoped history resumes without omissions or unrelated metadata');
    erLhcoreClassModelChat::$queries=0;
    $h=runScopedHistoryPage($source,3);
    check($h['status']===200&&$h['payload']['items']===[]&&$h['payload']['pagination']['scanned']===0&&$h['payload']['pagination']['nextBeforeId']===0&&!$h['payload']['pagination']['hasMore']&&erLhcoreClassModelChat::$queries===0,'No authorized history must not query unrelated ORM rows or expose global history bounds');
    $h=runScopedHistoryPage($source,4,['filter'=>'closed']);
    check(array_column($h['payload']['items'],'id')===range(7,1)&&$h['payload']['pagination']['scanned']===7,'Closed scoped history follows actual authorization');
    $h=runScopedHistoryPage($source,99);
    check($h['status']===403&&!isset($h['payload']['pagination']),'Missing operator cannot obtain history or cursor metadata');
    erLhcoreClassModelUser::$fault=true;erLhcoreClassModelChat::$queries=0;
    try{
        $h=runScopedHistoryPage($source,2);
        check($h['status']===503&&!isset($h['payload']['pagination'])&&erLhcoreClassModelChat::$queries===0,'Initial role outage is unavailable, not empty history or definitive denial');
    }finally{erLhcoreClassModelUser::$fault=false;}
    erLhcoreClassModelChat::$afterQuery=function(){throw new RuntimeException('synthetic native hydration fault');};
    try{
        $h=runScopedHistoryPage($source,2);
        check($h['status']===503&&!isset($h['payload']['items'])&&!isset($h['payload']['pagination']),'Native history hydration outage must not silently consume the cursor');
    }finally{erLhcoreClassModelChat::$afterQuery=null;}
    // The authoritative real SQL still selects id 37, but native ORM
    // silently omits it. No history cursor or partial response may escape.
    $healthyRows=erLhcoreClassModelChat::$rows;
    erLhcoreClassModelChat::$rows=array_values(array_filter($healthyRows,static fn($row)=>$row->id!==37));
    try{
        $h=runScopedHistoryPage($source,2,['pageSize'=>10]);
        check($h['status']===503&&!isset($h['payload']['items'])&&!isset($h['payload']['pagination']),
            'Partial native hydration cannot skip an authorized SQL candidate');
    }finally{erLhcoreClassModelChat::$rows=$healthyRows;}
    $h=runScopedHistoryPage($source,2,['pageSize'=>10]);
    check($h['status']===200&&array_column($h['payload']['items'],'id')===range(37,28),
        'Same cursor retries without losing the omitted authorized candidate');
    erLhcoreClassModelChat::$afterQuery=function(){erLhcoreClassModelUser::$fault=true;};
    try{
        $h=runScopedHistoryPage($source,2);
        check($h['status']===503&&!isset($h['payload']['items'])&&!isset($h['payload']['pagination']),'Role storage failure after hydration cannot serialize stale history');
    }finally{erLhcoreClassModelChat::$afterQuery=null;erLhcoreClassModelUser::$fault=false;}
    erLhcoreClassModelChat::$afterQuery=function()use($db){$db->exec('DELETE FROM lh_userdep WHERE user_id=2');};
    try{
        $h=runScopedHistoryPage($source,2,['pageSize'=>10]);
        check($h['status']===403&&!isset($h['payload']['items'])&&!isset($h['payload']['pagination']),'Revoked department during hydration must discard the entire stale history response');
    }finally{
        erLhcoreClassModelChat::$afterQuery=null;$db->exec('INSERT INTO lh_userdep VALUES(1,2,5,0)');
        // The fixture executes multiple HTTP requests in a single process.
        // Restore the same cache state a fresh request would load.
        koshopLoadOperatorContext(2,true,true);
    }
    erLhcoreClassModelChat::$afterQuery=function()use($db){$db->exec('UPDATE lh_chat SET dep_id=9 WHERE id=37');};
    try{
        $h=runScopedHistoryPage($source,2,['pageSize'=>10]);
        check($h['status']===403&&!isset($h['payload']['items'])&&!isset($h['payload']['pagination']),'Transferred returned row after hydration must not serialize stale preview or pagination');
    }finally{
        erLhcoreClassModelChat::$afterQuery=null;$db->exec('UPDATE lh_chat SET dep_id=5 WHERE id=37');
    }
    echo "PASS actual scoped history before budget/ORM, cursor and current authority ($driver).\n";

    // Native ORM rows and the role context can become stale after the SQL
    // window is hydrated. This tests actual live response construction,
    // not merely a standalone policy helper.
    erLhcoreClassModelChat::$afterQuery=function()use($db){$db->exec('DELETE FROM lh_userdep WHERE user_id=2');};
    try{
        $live=runLivePageDetailed($source,2);
        check($live['status']===403&&!isset($live['payload']['items'])&&!isset($live['payload']['pagination']),'Live inbox must not publish previews/counts after role scope is revoked during hydration');
    }finally{
        erLhcoreClassModelChat::$afterQuery=null;$db->exec('INSERT INTO lh_userdep VALUES(1,2,5,0)');
        koshopLoadOperatorContext(2,true,true);
    }
    erLhcoreClassModelChat::$afterQuery=function()use($db){$db->exec('UPDATE lh_chat SET dep_id=9 WHERE id=37');};
    try{
        $live=runLivePageDetailed($source,2);
        check($live['status']===403&&!isset($live['payload']['items'])&&!isset($live['payload']['pagination']),'Live inbox must not expose stale preview or counts after shop reassignment during hydration');
    }finally{erLhcoreClassModelChat::$afterQuery=null;$db->exec('UPDATE lh_chat SET dep_id=5 WHERE id=37');}
    erLhcoreClassModelUser::$fault=true;erLhcoreClassModelChat::$queries=0;
    try{
        $live=runLivePageDetailed($source,2);
        check($live['status']===503&&!isset($live['payload']['items'])&&erLhcoreClassModelChat::$queries===0,'Current authority storage outage cannot become definite denial or use stale permissions');
    }finally{erLhcoreClassModelUser::$fault=false;}
    erLhcoreClassModelChat::$afterQuery=function(){erLhcoreClassModelUser::$fault=true;};
    try{
        $live=runLivePageDetailed($source,2);
        check($live['status']===503&&!isset($live['payload']['items'])&&!isset($live['payload']['pagination']),'Live inbox current authority outage after hydration remains unavailable');
    }finally{erLhcoreClassModelChat::$afterQuery=null;erLhcoreClassModelUser::$fault=false;koshopLoadOperatorContext(2,true,true);}
    $live=runLivePageDetailed($source,2);
    check($live['status']===200&&array_column($live['payload']['items'],'id')===range(37,8),'Verified current authority recovers authorized live window');
    erLhcoreClassModelChat::$afterQuery=function()use($db){$db->exec('UPDATE lh_chat SET status=0 WHERE id=37');};
    try{
        $live=runLivePageDetailed($source,2);
        check($live['status']===200&&in_array(37,array_column($live['payload']['items'],'id'),true),'Normal status changes within current read scope must not falsely revoke the live view');
    }finally{erLhcoreClassModelChat::$afterQuery=null;$db->exec('UPDATE lh_chat SET status=1 WHERE id=37');}
    echo "PASS live inbox post-hydration ownership/scope and temporary authority ($driver).\n";
    // Simulate a row reassigned between scoped SQL and ORM hydration.
    foreach(erLhcoreClassModelChat::$rows as $row)if($row->id===37)$row->dep_id=9;
    $r=runPage($source,1,'online',true,100,2);
    check(array_column($r['items'],'id')===range(36,8),'Canonical authorization after hydration must deny reassigned chat');
    echo "PASS actual scoped live inbox before LIMIT and fresh hydrated row check ($driver).\n";
}
verifyScopedLiveWindow(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]),$source);
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    verifyScopedLiveWindow(new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]),$source);
}

erLhcoreClassModelChat::$rows=[
    (object)['id'=>901,'last_msg_id'=>901,'latestMessageTime'=>901,'status'=>1,'user_id'=>0,'dep_id'=>0,'lastMessage'=>str_repeat('汉',3000).'TAIL_NEEDLE'],
    (object)['id'=>900,'last_msg_id'=>900,'latestMessageTime'=>900,'status'=>1,'user_id'=>0,'dep_id'=>0,'lastMessage'=>'short fixture']
];
loadPureLiveFixtureDb();
$list=runPage($source,1,'online',false,500);
check(strlen($list['items'][0]['lastMessage'])<=2048&&preg_match('//u',$list['items'][0]['lastMessage'])===1&&!empty($list['items'][0]['lastMessageTruncated']),
    'Expanded list must return a bounded UTF-8 preview instead of full message');
check($list['items'][1]['lastMessage']==='short fixture'&&empty($list['items'][1]['lastMessageTruncated']),'Short preview remains unchanged');
$search=runPage($source,1,'online',false,500,1,'TAIL_NEEDLE');
check(array_column($search['items'],'id')===[901]&&!str_contains($search['items'][0]['lastMessage'],'TAIL_NEEDLE'),
    'Search must match the original full text before bounding the serialized preview');
echo "PASS live inbox preview response budget preserves full-text search.\n";

