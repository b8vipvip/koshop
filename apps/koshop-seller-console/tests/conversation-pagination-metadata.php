<?php
class CapturedOutput extends Exception {}
class erLhcoreClassModelChat {
    public static array $rows = [];
    public static function getList(array $query): array {
        $rows=self::matching($query);
        usort($rows, fn($a,$b)=>[$b->time,$b->id]<=>[$a->time,$a->id]);
        return array_slice($rows,0,$query['limit']);
    }
    public static function getCount(array $query): int { return count(self::matching($query)); }
    private static function matching(array $query): array {
        return array_values(array_filter(self::$rows, fn($r)=>!isset($query['filter']['status']) || $query['filter']['status']===$r->status));
    }
}
function chatItem($c,$last=null,$unreadCount=0): array { return ['id'=>$c->id,'lastMessageTime'=>$c->latestMessageTime,'unreadCount'=>$unreadCount]; }
function koshopChatItems($chats): array { return array_map(fn($chat)=>chatItem($chat),$chats); }
function out($payload): never { throw new CapturedOutput(json_encode($payload,JSON_THROW_ON_ERROR)); }
function check($ok,string $why): void { if(!$ok) throw new RuntimeException($why); }
function runPage(string $source,int $page,string $filter=''): array {
    $action='conversations';
    $_GET=['page'=>$page,'pageSize'=>30,'filter'=>$filter];
    try { eval($source); } catch(CapturedOutput $e) { return json_decode($e->getMessage(),true,flags:JSON_THROW_ON_ERROR); }
    throw new RuntimeException('No conversations response.');
}
$source=file_get_contents($argv[1] ?? __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$a=strpos($source, "    if (\$action === 'conversations') {");
$b=strpos($source, '$c = erLhcoreClassModelChat::fetch($id);', $a);
check($a!==false && $b!==false,'Could not find endpoint branch');
$source=substr($source,$a,$b-$a);
for($i=1;$i<=131;$i++) erLhcoreClassModelChat::$rows[]=(object)['id'=>$i,'time'=>$i,'latestMessageTime'=>$i===1?999:$i,'status'=>$i<=70?2:1];
$closed=runPage($source,3,'closed');
$p=$closed['pagination'];
check($p['total']===70,'Closed total must use the list filter, not all chats');
check($p['availableTotal']===70 && $p['truncated']===false && count($closed['items'])===10,'Closed list is fully pageable');
$all=runPage($source,4);
$p=$all['pagination'];
check($p['total']===131 && $p['availableTotal']===100 && $p['truncated']===true && count($all['items'])===10,'Unfiltered total and available range must be distinct');
check(runPage($source,5)['items']===[],'Cap remains in place');
echo "PASS exact endpoint branch: filtered count 70; unfiltered total 131, pageable 100 explicitly flagged; unaffected cap/order.\n";
