<?php
class CapturedOutput extends Exception {}
class erLhcoreClassModelChat {
    public static array $rows = [];
    public static int $queries = 0;
    public static function getList(array $query): array {
        self::$queries++;
        $rows=self::matching($query);
        usort($rows, fn($a,$b)=>[$b->last_msg_id,$b->id]<=>[$a->last_msg_id,$a->id]);
        return array_slice($rows,0,$query['limit']);
    }
    public static function getCount(array $query): int { return count(self::matching($query)); }
    private static function matching(array $query): array {
        return array_values(array_filter(self::$rows, fn($r)=>
            (!isset($query['filter']['status']) || $query['filter']['status']===$r->status) &&
            (!isset($query['filterlt']['status']) || $r->status<$query['filterlt']['status'])));
    }
}
function chatItem($c,$last=null,$unreadCount=0): array { return ['id'=>$c->id,'lastMessageTime'=>$c->latestMessageTime,'unreadCount'=>$unreadCount,'status'=>$c->status===2?'closed':'active','isOnline'=>$c->status!==2]; }
function koshopChatItems($chats): array { return array_map(fn($chat)=>chatItem($chat),$chats); }
// This pagination fixture isolates candidate-window behavior; authorization is covered separately.
function koshopFilterChatsForOperator($chats, $operatorId): array { return $chats; }
function koshopLoadOperatorContext($operatorId): array { return array('all_departments'=>1,'allow_open_remote'=>true,'allow_open_closed'=>true); }
function out($payload,$status=200): never { throw new CapturedOutput(json_encode(['status'=>$status,'payload'=>$payload],JSON_THROW_ON_ERROR)); }
function check($ok,string $why): void { if(!$ok) throw new RuntimeException($why); }
function runPage(string $source,int $page,string $filter='online',bool $poll=false,int $pageSize=30): array {
    $action='conversations';
    $operatorId=1;
    $_GET=['page'=>$page,'pageSize'=>$pageSize,'filter'=>$filter];
    if($poll) $_GET['poll']='1';
    try { eval($source); } catch(CapturedOutput $e) { return json_decode($e->getMessage(),true,flags:JSON_THROW_ON_ERROR)['payload']; }
    throw new RuntimeException('No conversations response.');
}
$source=file_get_contents($argv[1] ?? __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
require_once dirname($argv[1] ?? __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php').'/conversation-filters.php';
require_once dirname($argv[1] ?? __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php').'/message-page-request.php';
$a=strpos($source, "    if (\$action === 'conversations') {");
$b=strpos($source, '$c = erLhcoreClassModelChat::fetch($id);', $a);
check($a!==false && $b!==false,'Could not find endpoint branch');
$source=substr($source,$a,$b-$a);
for($i=1;$i<=201;$i++) erLhcoreClassModelChat::$rows[]=(object)['id'=>$i,'time'=>$i,'last_msg_id'=>$i===71?9999:$i,'latestMessageTime'=>$i===71?999:$i,'status'=>$i<=70?2:1];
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
