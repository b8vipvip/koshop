<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/conversation-filters.php';
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/message-page-request.php';

class CapturedHistoryPage extends Exception {}
class erLhcoreClassModelChat {
    public static array $rows = [];
    public static array $queries = [];
    public static string $hydrationFault = '';
    public static int $faultQuery = 1;

    public static function getList(array $params): array {
        self::$queries[] = $params;
        $rows = self::$rows;
        if (isset($params['filter']['status'])) {
            $rows = array_values(array_filter($rows, fn($chat) => (int)$chat->status === (int)$params['filter']['status']));
        }
        if (isset($params['filterin']['id'])) {
            $rows=array_values(array_filter($rows,fn($chat)=>in_array((int)$chat->id,$params['filterin']['id'],true)));
        }
        if (isset($params['filterlt']['id'])) {
            $rows = array_values(array_filter($rows, fn($chat) => (int)$chat->id < (int)$params['filterlt']['id']));
        }
        usort($rows, fn($a, $b) => $b->id <=> $a->id);
        $rows=array_slice($rows,0,(int)$params['limit']);
        if(count(self::$queries)===self::$faultQuery){
            if(self::$hydrationFault==='missing')array_shift($rows);
            elseif(self::$hydrationFault==='empty')$rows=[];
            elseif(self::$hydrationFault==='duplicate'&&count($rows)>1)$rows[0]=$rows[1];
            elseif(self::$hydrationFault==='foreign')$rows[0]=(object)['id'=>999999,'status'=>1];
        }
        return $rows;
    }
}
// This cursor fixture isolates history paging; the operator policy is tested separately.
// The actual scoped SQL and final DB authority are exercised by
// conversation-pagination-metadata.php; these isolated fixtures stress
// sparse/stale hydration and the route's keyset/search semantics.
function koshopLoadOperatorContext($id,$refresh=false,$strict=false){return ['id'=>$id];}
function koshopOperatorReadScopeMatches($before,$after){return $before===$after;}
function koshopOperatorNonNegativeId($id){return is_int($id)&&$id>=0?$id:null;}
function koshopGetOperatorHistoryChatIds($context,$id,$closed,$before,$limit){
    $rows=array_filter(erLhcoreClassModelChat::$rows,fn($chat)=>($chat->selected??$chat->allowed??true)&&
        (!$closed||(int)$chat->status===2)&&(!$before||(int)$chat->id<$before));
    $ids=array_map(fn($chat)=>(int)$chat->id,$rows);
    rsort($ids,SORT_NUMERIC);
    return array_slice($ids,0,$limit);
}
function koshopOperatorHistoryIdsStillVisible($context,$id,$closed,$ids){return true;}
function koshopFilterChatsForOperator($chats, $operatorId): array {
    return array_values(array_filter($chats, fn($chat) => $chat->allowed ?? true));
}
function koshopChatItems($chats): array {
    return array_map(function($chat) {
        return array(
            'id' => (int)$chat->id,
            'status' => (int)$chat->status === 2 ? 'closed' : 'active',
            'isOnline' => false,
            'isStarred' => ((int)$chat->id % 3) === 0,
            'hasOrders' => ((int)$chat->id % 5) === 0,
            'hasProduct' => ((int)$chat->id % 7) === 0,
            'source' => ((int)$chat->id % 11) === 0 ? 'marketing' : 'storefront',
            'buyerName' => 'Buyer ' . (int)$chat->id,
            'lastMessage' => $chat->lastMessage ?? ('Message ' . (int)$chat->id),
            'buyerEmail' => '',
            'buyerPhone' => '',
            'lastMessageTime' => (int)$chat->id,
        );
    }, $chats);
}
function out($payload, $status = 200): never {
    throw new CapturedHistoryPage(json_encode(array('payload' => $payload, 'status' => $status), JSON_THROW_ON_ERROR));
}
function historyCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$source = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$start = strpos($source, 'if ($action === \'conversations\') {');
$end = strpos($source, "\n\n    " . '$c = koshopSellerRequireCurrentReadChat($id,$operatorId);', $start);
historyCheck($start !== false && $end !== false, 'Could not locate conversations endpoint.');
$branch = substr($source, $start, $end - $start);

for ($i = 1; $i <= 131; $i++) {
    erLhcoreClassModelChat::$rows[] = (object) array('id' => $i, 'status' => ($i % 2 === 0 ? 2 : 1));
}

function runHistoryPage(string $branch, array $query): array {
    $action = 'conversations';
    $id = 0;
    $operatorId = 1;
    $_GET = $query;
    erLhcoreClassModelChat::$queries = [];
    try {
        eval($branch);
    } catch (CapturedHistoryPage $response) {
        return json_decode($response->getMessage(), true, flags: JSON_THROW_ON_ERROR);
    }
    throw new RuntimeException('History endpoint did not return a response.');
}

$first = runHistoryPage($branch, array('history' => '1', 'pageSize' => 50, 'filter' => 'all'));
$firstIds = array_column($first['payload']['items'], 'id');
historyCheck($first['status'] === 200 && $firstIds === range(131, 82), 'First history page must return 50 conversations in stable descending ID order.');
historyCheck($first['payload']['pagination']['hasMore'] === true && $first['payload']['pagination']['nextBeforeId'] === 82,
    'First history page must return a stable before_id cursor.');

$second = runHistoryPage($branch, array('history' => '1', 'pageSize' => 50, 'filter' => 'all', 'before_id' => 82));
$secondIds = array_column($second['payload']['items'], 'id');
historyCheck($secondIds === range(81, 32), 'Second history page must continue after the cursor without duplicates.');
historyCheck(count(array_intersect($firstIds, $secondIds)) === 0, 'History pages must not overlap.');

$third = runHistoryPage($branch, array('history' => '1', 'pageSize' => 50, 'filter' => 'all', 'before_id' => 32));
$thirdIds = array_column($third['payload']['items'], 'id');
historyCheck($thirdIds === range(31, 1) && $third['payload']['pagination']['hasMore'] === false,
    'Final history page must return all remaining conversations and stop.');

$closed = runHistoryPage($branch, array('history' => '1', 'pageSize' => 50, 'filter' => 'closed'));
$closedIds = array_column($closed['payload']['items'], 'id');
historyCheck($closedIds === range(130, 32, -2), 'Closed history must apply the same status filter to results and pagination.');
historyCheck($closed['payload']['pagination']['hasMore'] === true && $closed['payload']['pagination']['nextBeforeId'] === 32,
    'Closed history cursor must point to the last returned closed conversation.');

$search = runHistoryPage($branch, array('history' => '1', 'pageSize' => 50, 'filter' => 'all', 'keyword' => 'Buyer 1'));
historyCheck(count($search['payload']['items']) === 43, 'History search must scan older batches until the requested page is filled or the archive ends.');
historyCheck($search['payload']['pagination']['hasMore'] === false, 'Search should report no more pages after scanning the complete fixture.');


// Native ORM can return partial or malformed arrays without throwing. SQL
// selection is still complete, so the response must not consume the stable
// history cursor or expose a partial successful page.
foreach(['missing','empty','duplicate','foreign'] as $fault){
    erLhcoreClassModelChat::$hydrationFault=$fault;
    try{
        $bad=runHistoryPage($branch,['history'=>'1','pageSize'=>50,'filter'=>'all']);
        historyCheck($bad['status']===503&&!isset($bad['payload']['items'])&&!isset($bad['payload']['pagination']),
            'Incomplete or invalid hydration must fail without advancing history: '.$fault);
    }finally{erLhcoreClassModelChat::$hydrationFault='';}
}
erLhcoreClassModelChat::$hydrationFault='missing';erLhcoreClassModelChat::$faultQuery=2;
try{
    // First batch does not fill the requested page; the second is incomplete.
    $bad=runHistoryPage($branch,['history'=>'1','pageSize'=>50,'filter'=>'all','keyword'=>'Buyer 1']);
    historyCheck($bad['status']===503&&!isset($bad['payload']['pagination']),'Failure after a complete earlier batch cannot acknowledge a partial cursor');
}finally{erLhcoreClassModelChat::$hydrationFault='';erLhcoreClassModelChat::$faultQuery=1;}
$retry=runHistoryPage($branch,['history'=>'1','pageSize'=>50,'filter'=>'all']);
historyCheck(array_column($retry['payload']['items'],'id')===range(131,82)&&$retry['payload']['pagination']['nextBeforeId']===82,
    'Retrying the same history cursor recovers all original authorized rows');
echo "PASS history incomplete, duplicated and foreign hydration fail without consuming cursor.\n";

/* Restricted operators may see only a subset of every raw batch. A short
 * authorized batch must not be mistaken for the end of the archive. */
erLhcoreClassModelChat::$rows = [];
for ($i = 1; $i <= 230; $i++) {
    erLhcoreClassModelChat::$rows[] = (object) ['id' => $i, 'status' => 1, 'allowed' => $i <= 130 && $i % 2 === 0];
}
$restricted = runHistoryPage($branch, ['history' => '1', 'pageSize' => 30, 'filter' => 'all']);
historyCheck(array_column($restricted['payload']['items'], 'id') === range(130, 72, -2),
    'A fully filtered first raw batch must not hide older authorized conversations.');
historyCheck($restricted['payload']['pagination']['hasMore'] === true && $restricted['payload']['pagination']['nextBeforeId'] === 72,
    'Restricted history must retain the last returned authorized cursor.');
$restrictedNext = runHistoryPage($branch, ['history' => '1', 'pageSize' => 50, 'filter' => 'all', 'before_id' => 72]);
historyCheck(array_column($restrictedNext['payload']['items'], 'id') === range(70, 2, -2),
    'Restricted history must return remaining authorized conversations without duplicates.');
historyCheck($restrictedNext['payload']['pagination']['hasMore'] === false, 'A short raw batch must terminate history.');

erLhcoreClassModelChat::$rows = [];
for ($i = 1; $i <= 620; $i++) {
    erLhcoreClassModelChat::$rows[] = (object) ['id' => $i, 'status' => 1, 'allowed' => $i <= 120];
}
$budget = runHistoryPage($branch, ['history' => '1', 'pageSize' => 50, 'filter' => 'all']);
historyCheck(array_column($budget['payload']['items'],'id')===range(120,71) && $budget['payload']['pagination']['scanned']===100 &&
    $budget['payload']['pagination']['hasMore']===true && !$budget['payload']['pagination']['truncated'] &&
    $budget['payload']['pagination']['nextBeforeId']===71,
    'Scoped history must reach older authorized rows directly without spending budget on unrelated chats.');
$resumed = runHistoryPage($branch, ['history' => '1', 'pageSize' => 50, 'filter' => 'all', 'before_id' => 71]);
historyCheck(array_column($resumed['payload']['items'], 'id') === range(70,21),
    'Scoped scan cursor must allow the next request to reach older authorized history.');
// Simulate genuine scope change between selection and hydration: the initial
// scoped IDs are selected but no longer readable in the hydrated model.
foreach(erLhcoreClassModelChat::$rows as $row)$row->selected=true;
$stale = runHistoryPage($branch, ['history'=>'1','pageSize'=>50,'filter'=>'all']);
historyCheck($stale['payload']['items']===[] && $stale['payload']['pagination']['scanned']===500 &&
    $stale['payload']['pagination']['hasMore']===true && $stale['payload']['pagination']['truncated']===true &&
    $stale['payload']['pagination']['nextBeforeId']===121,
    'Fully filtered authorized-at-selection batches still preserve the raw scoped scan boundary.');
$recovered = runHistoryPage($branch, ['history'=>'1','pageSize'=>50,'filter'=>'all','before_id'=>121]);
historyCheck(array_column($recovered['payload']['items'],'id')===range(120,71),'Sparse hydration cursor must not skip remaining authorized messages.');

echo "PASS read-only conversation history: cursor paging, no overlap, filters, search and bounded scan.\\n";

foreach ([
    ['before_id'=>'30.9'],['before_id'=>'3e1'],['before_id'=>['30']],['before_id'=>true],['before_id'=>null],
    ['before_id'=>'030'],['before_id'=>' 30'],['before_id'=>"30\n"],['before_id'=>(string)PHP_INT_MAX.'0'],
    ['pageSize'=>'2.5'],['pageSize'=>['30']],['pageSize'=>null],['history'=>['1']],['tab'=>['reception']],['keyword'=>['fixture']]
] as $invalid) {
    $response=runHistoryPage($branch,array_replace(['history'=>'1','pageSize'=>30,'filter'=>'all'],$invalid));
    historyCheck($response['status']===400&&erLhcoreClassModelChat::$queries===[],'Malformed history query must fail before ORM: '.json_encode($invalid));
}
foreach ([0,'0',''] as $initial) {
    $response=runHistoryPage($branch,['history'=>'1','pageSize'=>'50','filter'=>'all','before_id'=>$initial]);
    historyCheck($response['status']===200,'Legacy explicit initial cursor remains compatible');
}
echo "PASS history cursor and query validation before ORM.\n";

erLhcoreClassModelChat::$rows=[(object)['id'=>900,'status'=>1,'lastMessage'=>str_repeat('汉',3000).'HISTORY_TAIL']];
$preview=runHistoryPage($branch,['history'=>'1','pageSize'=>50,'filter'=>'all','keyword'=>'HISTORY_TAIL']);
historyCheck(array_column($preview['payload']['items'],'id')===[900],'Historical search matches the original full preview text');
$last=$preview['payload']['items'][0];
historyCheck(strlen($last['lastMessage'])<=2048&&preg_match('//u',$last['lastMessage'])===1&&!empty($last['lastMessageTruncated']),'Historical list likewise bounds the serialized preview');
echo "PASS read-only history preview cap does not truncate search.\n";

// Optional cross-language acceptance: emit actual PHP route fixtures with
// their requested cursor. The frontend contract test consumes them without
// inventing pagination metadata in JavaScript.
if(in_array('--emit-history-contract',$argv??[],true)){
    $emptyTerminal=runHistoryPage($branch,['history'=>'1','pageSize'=>50,'filter'=>'all','before_id'=>900]);
    historyCheck($emptyTerminal['payload']['items']===[]&&$emptyTerminal['payload']['pagination']['scanned']===0&&
        $emptyTerminal['payload']['pagination']['nextBeforeId']===900&&!$emptyTerminal['payload']['pagination']['hasMore'],
        'A truly empty terminal scan preserves the requested cursor');
    $cases=[
        ['first',0,$first],['second',82,$second],['third',32,$third],['closed',0,$closed],
        ['search',0,$search],['restrictedNext',72,$restrictedNext],['budget',0,$budget],
        ['resumed',71,$resumed],['stale',0,$stale],['recovered',121,$recovered],
        ['legacyInitial',0,$response],['preview',0,$preview],['emptyTerminal',900,$emptyTerminal]
    ];
    $result=array_map(static fn($case)=>['name'=>$case[0],'beforeId'=>$case[1],'status'=>$case[2]['status'],'data'=>$case[2]['payload']],$cases);
    echo "\nKOSHOP_HISTORY_CONTRACT=",json_encode($result,JSON_THROW_ON_ERROR|JSON_UNESCAPED_UNICODE),"\n";
}

