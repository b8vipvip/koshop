<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/identity.php';
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-dujiao-policy.php';
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-buyer-api.php';
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-idempotency.php';
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/chat-content-url.php';
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-request-guard.php';
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/rate-limit.php';

function checkOwnership(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$valid = json_encode(array('status_code' => 0, 'data' => array('id' => 42)));
checkOwnership(koshopPublicIdentityIdFromResponse(200, $valid) === '42', 'A valid authenticated /me response must provide the verified user ID.');
checkOwnership(koshopPublicIdentityIdFromResponse(401, $valid) === null, 'An HTTP 401 response must not establish identity.');
checkOwnership(koshopPublicIdentityIdFromResponse(200, '{invalid') === null, 'Malformed JSON must not establish identity.');

// Exercise the actual verifier response boundary, not a coerced ID. Explicit
// denial is different from temporary failures and never grants a guest identity.
$deniedIdentityResponses=[
    [['status'=>401,'raw'=>''],401],
    [['status'=>403,'raw'=>'{truncated'],403],
    [['status'=>200,'raw'=>'{"status_code":401,"data":{"id":42}}'],401],
    [['status'=>200,'raw'=>'{"status_code":"403","data":null}'],403],
    [null,503],
    [['status'=>503,'raw'=>'{"status_code":401}'],503],
    [['status'=>200,'raw'=>'{"status_code":"0401","data":null}'],503],
    [['status'=>200,'raw'=>'{"status_code":0,"data":{"id":true}}'],503],
    [['status'=>200,'raw'=>'{invalid'],503]
];
foreach($deniedIdentityResponses as [$response,$expected]){
    try{koshopPublicRequireVerifiedIdentityResponse($response);throw new RuntimeException('Denied or unusable identity established a buyer');}
    catch(KoshopPublicIdempotencyException $e){checkOwnership($e->httpStatus===$expected,'Exact credential denial versus verification unavailable');}
}
checkOwnership(koshopPublicRequireVerifiedIdentityResponse(['status'=>200,'raw'=>$valid])===['id'=>'42'],'Actual complete verified response retains canonical ID');
$previousIdentityBase=getenv('DUJIAO_API_BASE');
putenv('DUJIAO_API_BASE');
try{
    checkOwnership(koshopVerifyBuyerIdentity('')===null,'Credential-free guest remains authorized as guest');
    checkOwnership(koshopPublicBuyerBearer(" \t ")===''&&koshopPublicBuyerBearer("Bearer\tfixture")==='Bearer fixture','Only HTTP optional whitespace is normalized');
    foreach(["invalid","Bearer\r\nfixture","Bearer fixture\x00","\x00","\r\n"] as $invalidHeader){
        try{koshopVerifyBuyerIdentity($invalidHeader);throw new RuntimeException('Invalid header was accepted');}
        catch(KoshopPublicIdempotencyException $e){checkOwnership($e->httpStatus===401,'Malformed account authorization is rejected before upstream I/O');}
    }
    try{koshopVerifyBuyerIdentity('Bearer fixture');throw new RuntimeException('Unavailable verifier was treated as guest');}
    catch(KoshopPublicIdempotencyException $e){checkOwnership($e->httpStatus===503,'No identity verifier configuration is temporary unavailability');}
}finally{
    if($previousIdentityBase===false)putenv('DUJIAO_API_BASE');else putenv('DUJIAO_API_BASE='.$previousIdentityBase);
}

checkOwnership(koshopPublicIdentityIdFromResponse(200, json_encode(array('status_code' => 401, 'data' => array('id' => 42)))) === null, 'A business-level auth error must not establish identity.');
checkOwnership(koshopPublicIdentityIdFromResponse(200, json_encode(array('status_code' => 0, 'data' => array()))) === null, 'A response without a user ID must not establish identity.');

foreach (array(null, false, 0.5, 'error', '0abc', array()) as $invalidStatus) {
    checkOwnership(koshopPublicIdentityIdFromResponse(200, json_encode(array('status_code' => $invalidStatus, 'data' => array('id' => 42)))) === null,
        'Only a canonical successful business status may establish identity');
}
foreach (array(42.9, '4.2e1', '042', true, '-42', '42.0', array('42')) as $invalidId) {
    checkOwnership(koshopPublicIdentityIdFromResponse(200, json_encode(array('status_code' => 0, 'data' => array('id' => $invalidId)))) === null,
        'An invalid decimal identifier must not be converted into a different buyer');
}
checkOwnership(koshopPublicIdentityIdFromResponse(200, '{"status_code":"0","data":{"user":{"id":"42"}}}') === '42',
    'Canonical string status and nested decimal user ID remain supported');
checkOwnership(koshopPublicIdentityIdFromResponse(200, '{"status_code":0,"data":{"id":9223372036854775808}}') === '9223372036854775808',
    'A large integer ID must preserve the exact value rather than overflow');

$forged = array('koshop_user_id' => '999', 'koshop_guest_order_ids' => array('order-secret'));
checkOwnership(koshopPublicOrderUserId($forged, null) === '', 'Client-supplied user ID and guest order IDs must never grant access.');
checkOwnership(koshopPublicOrderUserId($forged, array('id' => '42')) === '', 'A token for a different account must not read this chat order set.');
checkOwnership(koshopPublicOrderUserId(array('koshop_user_id' => '42'), array('id' => '42')) === '42', 'The matching verified account may read its own orders.');
checkOwnership(koshopPublicOrderUserId(array(), array('id' => '42')) === '42', 'A verified identity may bind an unbound chat session.');


class CapturedStartResponse extends RuntimeException {
    public function __construct(public array $payload, public int $status) { parent::__construct('captured start'); }
}
#[AllowDynamicProperties]
class erLhcoreClassModelChat {
    public static array $saved = [];
    public static array $nicks = [];
    public static ?PDO $nickDb = null;
    public int $id = 1;
    public function saveThis() {
        $db=ezcDbInstance::get();
        $db->prepare('INSERT INTO lh_chat(hash,chat_variables,nick,status,user_id,dep_id,user_status,time) VALUES(?,?,?,?,?,?,?,?)')
            ->execute([$this->hash,$this->chat_variables,$this->nick,$this->status,$this->user_id,$this->dep_id,$this->user_status,$this->time]);
        $this->id=(int)$db->lastInsertId();
        self::$nicks[]=$this->nick;
        self::$saved[] = json_decode($this->chat_variables, true);
    }
}
function pout($p, $status=200) { throw new CapturedStartResponse($p, (int)$status); }
function pbody($maxBytes=16384) { if(isset($GLOBALS['fixtureCardBody']))return $GLOBALS['fixtureCardBody']; $body=['name'=>($GLOBALS['fixtureName']??'fixture'),'source'=>($GLOBALS['fixtureSource']??'storefront'),'product'=>($GLOBALS['fixtureProduct'] ?? [])];if(array_key_exists('fixtureExpectedBuyerId',$GLOBALS))$body['expectedBuyerId']=$GLOBALS['fixtureExpectedBuyerId'];return $body; }
function ptext($value,$maxBytes,$fallback='') { return is_scalar($value)?koshopSafeUtf8Cut(trim((string)$value),(int)$maxBytes):$fallback; }
function purl($value,$allowRelative=true) { return (string)$value; }
function publicProductById($id,$strict=false,$slug='') { $GLOBALS['fixtureProductLookups']++; return array('productId'=>(string)$id,'title'=>'fixture','price'=>'1.00','cover'=>'','url'=>''); }
function enforcePublicLimit(...$args) {}
function fixtureVerifyBuyerIdentity() {
    $GLOBALS['fixtureVerifyCalls']=($GLOBALS['fixtureVerifyCalls']??0)+1;
    $fixture=$GLOBALS['fixtureVerifiedIdentity'];
    if(is_array($fixture)&&array_key_exists('fixtureResponse',$fixture))return koshopPublicRequireVerifiedIdentityResponse($fixture['fixtureResponse']);
    return $fixture;
}

$publicSource = file_get_contents(dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php');
$start = strpos($publicSource, "if(\$action==='start'){");
$end = strpos($publicSource, "\n", $start);
checkOwnership($start !== false && $end !== false, 'Could not locate public start branch');
$startBranch = str_replace('koshopVerifyBuyerIdentity()', 'fixtureVerifyBuyerIdentity()', substr($publicSource, $start, $end-$start));
function runFixtureStart($startBranch, $auth, $identity) {
    $db=erLhcoreClassModelChat::$nickDb??new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
    ezcDbInstance::$db=$db;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $auto=$driver==='mysql'?'BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY':'INTEGER PRIMARY KEY AUTOINCREMENT';
    $nick=$driver==='mysql'?'VARCHAR(100) CHARACTER SET utf8mb4 NOT NULL':'TEXT NOT NULL CHECK(length(nick)<=100)';
    $engine=$driver==='mysql'?' ENGINE=InnoDB':'';
    $db->exec('CREATE TEMPORARY TABLE IF NOT EXISTS lh_chat(id '.$auto.',hash VARCHAR(40),chat_variables TEXT,nick '.$nick.',status INTEGER,user_id INTEGER,dep_id INTEGER,user_status INTEGER,time BIGINT)'.$engine);
    $db->exec('DELETE FROM lh_chat');
    $action = 'start';
    if ($auth === null) unset($_SERVER['HTTP_AUTHORIZATION']);
    else $_SERVER['HTTP_AUTHORIZATION'] = $auth;
    $GLOBALS['fixtureVerifiedIdentity'] = $identity;
    erLhcoreClassModelChat::$saved = [];
    erLhcoreClassModelChat::$nicks = [];
    $GLOBALS['fixtureProductLookups'] = 0;
    try { eval($startBranch); } catch (CapturedStartResponse $result) {
        if($result->status===200){
            $session=$result->payload['session']??[];
            $read=$db->prepare('SELECT hash,chat_variables FROM lh_chat WHERE id=?');
            $read->execute([$session['id']??0]);$row=$read->fetch(PDO::FETCH_ASSOC);
            checkOwnership(is_array($row)&&$row['hash']===$session['hash']&&json_decode($row['chat_variables'],true)===erLhcoreClassModelChat::$saved[0]&&!$db->inTransaction(),
                'Actual start route must return the committed native session identity');
            checkOwnership(($result->payload['verifiedBuyerId']??null)===erLhcoreClassModelChat::$saved[0]['koshop_user_id'],
                'Start receipt must confirm exact verified account of committed session, including guest');
        }else{
            checkOwnership((int)$db->query('SELECT COUNT(*) FROM lh_chat')->fetchColumn()===0,'Rejected startup must not persist a chat');
        }
        return [$result->status, erLhcoreClassModelChat::$saved];
    } catch(KoshopPublicIdempotencyException $error) {
        checkOwnership((int)$db->query('SELECT COUNT(*) FROM lh_chat')->fetchColumn()===0,'Rejected identity verifier must not persist a start');
        return [$error->httpStatus,erLhcoreClassModelChat::$saved];
    }
    throw new RuntimeException('Expected captured response');
}
foreach ([['Bearer fixture-valid-looking', null, 503], ['invalid authorization header', null, 401], ['Bearer fixture-invalid-id', ['id'=>true], 503]] as [$auth, $identity, $status]) {
    $GLOBALS['fixtureProduct'] = ['id'=>99];
    [$actual, $saved] = runFixtureStart($startBranch, $auth, $identity);
    checkOwnership($actual === $status && $saved === [] && $GLOBALS['fixtureProductLookups'] === 0,
        'Credentials supplied without verified identity must not create a guest chat.');
}
foreach($deniedIdentityResponses as [$response,$expected]){
    [$actual,$saved]=runFixtureStart($startBranch,'Bearer fixture-verified',['fixtureResponse'=>$response]);
    checkOwnership($actual===$expected&&$saved===[]&&$GLOBALS['fixtureProductLookups']===0,
        'Actual start route credential denial or unavailable verifier cannot persist or fetch guest context');
}
foreach ([true, 1.0, ' 1', '01', '1e2', [], '18446744073709551616'] as $invalid) {
    $GLOBALS['fixtureProduct'] = ['id'=>$invalid];
    [$status,$saved]=runFixtureStart($startBranch,null,null);
    checkOwnership($status===200&&count($saved)===1&&$GLOBALS['fixtureProductLookups']===0&&$saved[0]['koshop_last_product_id']==='',
        'Invalid optional product identity must be ignored without querying an unrelated product');
}
$GLOBALS['fixtureProduct'] = ['id'=>'18446744073709551615','slug'=>'fixture-product'];
[$status,$saved]=runFixtureStart($startBranch,null,null);
checkOwnership($status===200&&count($saved)===1&&$GLOBALS['fixtureProductLookups']===1,'Valid exact uint64 product with a public slug may be looked up');
$GLOBALS['fixtureProduct'] = [];
[$status, $guest] = runFixtureStart($startBranch, null, null);
checkOwnership($status === 200 && count($guest)===1 && $guest[0]['koshop_user_id']==='', 'Credential-free guest start must remain available.');
[$status, $buyer] = runFixtureStart($startBranch, 'Bearer fixture-verified', ['id'=>'42']);
checkOwnership($status===200 && count($buyer)===1 && $buyer[0]['koshop_user_id']==='42' && $buyer[0]['koshop_identity_verified']===1,
    'A verified buyer must create a chat carrying only the verified identity.');
foreach(['43','042',false,null] as $wrongBuyer){
    $GLOBALS['fixtureExpectedBuyerId']=$wrongBuyer;
    [$status,$saved]=runFixtureStart($startBranch,'Bearer fixture-verified',['id'=>'42']);
    checkOwnership($status===403&&$saved===[]&&$GLOBALS['fixtureProductLookups']===0,'Mismatched/invalid asserted profile must not create a server session');
}
$GLOBALS['fixtureExpectedBuyerId']='42';
[$status,$saved]=runFixtureStart($startBranch,'Bearer fixture-verified',['id'=>'42']);
checkOwnership($status===200&&$saved[0]['koshop_user_id']==='42','Matching expected buyer remains backward-compatible');
[$status,$saved]=runFixtureStart($startBranch,null,null);
checkOwnership($status===403&&$saved===[],'Expected account without credential cannot create a guest chat');
unset($GLOBALS['fixtureExpectedBuyerId']);


echo "PASS public chat order ownership: forged IDs denied; only verified matching buyer can access orders.\\n";

// The native ORM forwards nick unchanged to a VARCHAR(100) column. Test
// actual start route with a strict storage constraint, not a byte-only cap.
function verifyNativeStartNick(PDO $db,$startBranch){
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    if($driver==='mysql')$db->exec("SET SESSION sql_mode='STRICT_ALL_TABLES'");
    erLhcoreClassModelChat::$nickDb=$db;
    try{
        foreach([str_repeat('a',150),str_repeat('é',120),str_repeat('中',80),str_repeat('😀',60)] as $full){
            $GLOBALS['fixtureName']=$full;
            [$status,$saved]=runFixtureStart($startBranch,null,null);
            $expected=preg_match('/^.{1,100}/us',$full,$m)===1?$m[0]:'访客';
            checkOwnership($status===200&&$saved[0]['koshop_buyer_name']===$full&&erLhcoreClassModelChat::$nicks===[$expected],
                'Preserve full display name while fitting native VARCHAR(100) in '.$driver);
        }
        foreach([[],['marketing'],true,1,'invalid',' marketing '] as $invalid){
            $GLOBALS['fixtureSource']=$invalid;$GLOBALS['fixtureName']='fixture';
            set_error_handler(static function($severity,$message){throw new ErrorException($message,0,$severity);});
            try{[$status,$saved]=runFixtureStart($startBranch,null,null);}
            finally{restore_error_handler();}
            checkOwnership($status===200&&$saved[0]['koshop_source']==='storefront','Malformed source falls back without PHP warnings');
        }
        $GLOBALS['fixtureSource']='marketing';
        [$status,$saved]=runFixtureStart($startBranch,null,null);
        checkOwnership($status===200&&$saved[0]['koshop_source']==='marketing','Known marketing scope retained');
    }finally{erLhcoreClassModelChat::$nickDb=null;unset($GLOBALS['fixtureName'],$GLOBALS['fixtureSource']);}
    echo 'PASS native buyer nickname and typed source at actual start boundary ('.$driver.").\n";
}
verifyNativeStartNick(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]),$startBranch);
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1'){
    verifyNativeStartNick(new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]),$startBranch);
}

// Exercise the real context route with two stale copies of the same session.
class ezcDbInstance {
    public static PDO $db;
    public static function get(): PDO { return self::$db; }
}
class FixtureContextChat {
    public int $id=1;
    public string $chat_variables;
    public function __construct(string $raw) { $this->chat_variables=$raw; }
    public function updateThis(): void {
        ezcDbInstance::$db->prepare('UPDATE lh_chat SET chat_variables=? WHERE id=1')->execute([$this->chat_variables]);
    }
}
function vars($c) { return json_decode($c->chat_variables,true); }
function publicProduct($v) { return null; }
function publicOrders($v,$id) { $GLOBALS['fixtureOrderLookups']=($GLOBALS['fixtureOrderLookups']??0)+1;return [['id'=>$id]]; }
$oldSave = strpos($publicSource,'function savevars(');
if ($oldSave !== false) {
    $saveEnd = strpos($publicSource,' function markBuyerRead',$oldSave);
    eval(substr($publicSource,$oldSave,$saveEnd-$oldSave));
}
$ctxStart = strpos($publicSource,"if(\$action==='context'){");
$ctxEnd = strpos($publicSource,"if(\$action==='products')",$ctxStart);
$contextBranch=str_replace('koshopVerifyBuyerIdentity()','fixtureVerifyBuyerIdentity()',substr($publicSource,$ctxStart,$ctxEnd-$ctxStart));
function runFixtureContext($c,$branch,$buyer) {
    $action='context';$hash='fixture-hash';$sessionRateKey='fixture';
    $GLOBALS['fixtureVerifiedIdentity']=['id'=>$buyer];
    try { eval($branch); } catch (CapturedStartResponse $response) { return $response->payload+['fixtureStatus'=>$response->status]; }
    throw new RuntimeException('Expected captured context response');
}
$contextDb=new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
ezcDbInstance::$db=$contextDb;
$contextDb->exec('CREATE TABLE lh_chat (id INTEGER PRIMARY KEY,hash TEXT,chat_variables TEXT,identifier TEXT)');
$contextRaw='{"koshop_user_id":"","koshop_starred":1,"koshop_buyer_name":"FIRST_BUYER_FIXTURE"}';
$contextDb->prepare('INSERT INTO lh_chat VALUES(1,?,?,NULL)')->execute(['fixture-hash',$contextRaw]);
$one=new FixtureContextChat($contextRaw);$two=new FixtureContextChat($contextRaw);
$r1=runFixtureContext($one,$contextBranch,'42');$r2=runFixtureContext($two,$contextBranch,'43');
$stored=json_decode($contextDb->query('SELECT chat_variables FROM lh_chat')->fetchColumn(),true);
checkOwnership($r1['buyer']['id']==='42' && $r2['fixtureStatus']===403 &&
    ($r2['code']??null)==='CHAT_IDENTITY_MISMATCH'&&!isset($r2['buyer'])&&!isset($r2['product'])&&
    !str_contains(json_encode($r2),'FIRST_BUYER_FIXTURE')&&$stored['koshop_user_id']==='42',
    'A second verified account must not rebind or read first buyer context metadata.');
// Assert the actual context/order/card branches leave the existing durable
// verified account intact and never query orders when verification failed.
$ordersStart=strpos($publicSource,"if(\$action==='orders'){");
$cardStart=strpos($publicSource,"if(\$action==='send-card'){");
$uploadStart=strpos($publicSource,"if(\$action==='upload'){");
$actualBuyerBranches=[
    'context'=>$contextBranch,
    'orders'=>str_replace('koshopVerifyBuyerIdentity()','fixtureVerifyBuyerIdentity()',substr($publicSource,$ordersStart,$cardStart-$ordersStart)),
    'send-card'=>str_replace('koshopVerifyBuyerIdentity()','fixtureVerifyBuyerIdentity()',substr($publicSource,$cardStart,$uploadStart-$cardStart))
];
$verifiedRaw=$contextDb->query('SELECT chat_variables FROM lh_chat')->fetchColumn();
foreach($actualBuyerBranches as $action=>$branch){
    foreach($deniedIdentityResponses as [$response,$expected]){
        $_GET=[];$_SERVER['REQUEST_METHOD']=$action==='send-card'?'POST':'GET';
        $c=new FixtureContextChat($verifiedRaw);$hash='fixture-hash';$sessionRateKey='fixture';$id=1;
        $GLOBALS['fixtureVerifiedIdentity']=['fixtureResponse'=>$response];$GLOBALS['fixtureOrderLookups']=0;
        $GLOBALS['fixtureCardBody']=['koshopType'=>'order_card','orderId'=>'42','requestId'=>'buyer-denial-fixture-0001'];
        try{eval($branch);throw new RuntimeException('Unavailable or denied account route did not stop');}
        catch(KoshopPublicIdempotencyException $e){checkOwnership($e->httpStatus===$expected,'Current actual route preserves auth vs temporary failure: '.$action);}
        checkOwnership($contextDb->query('SELECT chat_variables FROM lh_chat')->fetchColumn()===$verifiedRaw&&$GLOBALS['fixtureOrderLookups']===0,
            'Account denial/unavailability must not mutate bound identity or query orders');
    }
}
foreach($actualBuyerBranches as $action=>$branch){
    $_GET=[];$_SERVER['REQUEST_METHOD']=$action==='send-card'?'POST':'GET';
    $c=new FixtureContextChat($verifiedRaw);$hash='fixture-hash';$sessionRateKey='fixture';$id=1;
    $GLOBALS['fixtureVerifiedIdentity']=['id'=>'43'];$GLOBALS['fixtureOrderLookups']=0;
    $GLOBALS['fixtureCardBody']=['koshopType'=>'order_card','orderId'=>'42','requestId'=>'buyer-mismatch-fixture-0001'];
    try{eval($branch);throw new RuntimeException('Different account reached buyer route');}
    catch(CapturedStartResponse $e){
        checkOwnership($e->status===403&&($e->payload['code']??null)==='CHAT_IDENTITY_MISMATCH'&&
            !isset($e->payload['buyer'])&&!isset($e->payload['items'])&&!isset($e->payload['product']),
            'Verified mismatch must not expose data or imply a guest: '.$action);
    }
    checkOwnership($contextDb->query('SELECT chat_variables FROM lh_chat')->fetchColumn()===$verifiedRaw&&$GLOBALS['fixtureOrderLookups']===0,
        'Verified mismatch must not change bound identity or query account data');
}
unset($GLOBALS['fixtureCardBody']);
echo "PASS verified identity denial/unavailability and mismatch preserved across actual buyer start/context/orders/order-card routes.\n";

// The actual lightweight account gate must not depend on product/order
// services. It exposes only the verified account ID for this exact chat.
foreach([
    ['1',['id'=>'42'],'42',200],
    ['1',['id'=>'43'],'42',403],
    ['1',null,'42',401],
    ['1',['fixtureResponse'=>null],'42',503],
    ['1',['id'=>'42'],null,400],
    ['1',['id'=>'42'],'042',400],
    ['0',['id'=>'42'],'42',400],
    [['1'],['id'=>'42'],'42',400],
] as [$flag,$fixture,$asserted,$expected]){
    $_GET=['identity_only'=>$flag];$_SERVER['REQUEST_METHOD']='GET';$action='context';$hash='fixture-hash';$sessionRateKey='fixture';$id=1;
    if($asserted===null)unset($_SERVER['HTTP_X_KOSHOP_EXPECTED_BUYER_ID']);else $_SERVER['HTTP_X_KOSHOP_EXPECTED_BUYER_ID']=$asserted;
    $c=new FixtureContextChat($verifiedRaw);$GLOBALS['fixtureVerifiedIdentity']=$fixture;
    $GLOBALS['fixtureOrderLookups']=0;$GLOBALS['fixtureVerifyCalls']=0;
    try{eval($contextBranch);throw new RuntimeException('Identity-only gate did not return');}
    catch(CapturedStartResponse $e){
        checkOwnership($e->status===$expected,'Actual identity-only route status');
        if($expected===200)checkOwnership($e->payload===['ok'=>true,'identityVerified'=>true,'buyer'=>['id'=>'42']],'Identity gate exposes no buyer metadata/order summary');
        else checkOwnership(!isset($e->payload['buyer'])&&!isset($e->payload['product']),'Denied identity gate exposes no metadata');
    }catch(KoshopPublicIdempotencyException $e){checkOwnership($e->httpStatus===$expected,'Unavailable identity-only verification remains unavailable');}
    checkOwnership($GLOBALS['fixtureOrderLookups']===0&&$contextDb->query('SELECT chat_variables FROM lh_chat')->fetchColumn()===$verifiedRaw,
        'Identity-only route cannot query order metadata or replace bound account');
    if($expected===400)checkOwnership($GLOBALS['fixtureVerifyCalls']===0,'Invalid identity-only flag must not contact provider');
}
// Check the expected local profile against the provider before a formerly
// unbound chat can be attributed to a different real account.
$unboundRaw='{"koshop_user_id":"","koshop_starred":1}';
$contextDb->prepare('INSERT INTO lh_chat VALUES(2,?,?,NULL)')->execute(['unbound-fixture',$unboundRaw]);
$_GET=['identity_only'=>'1'];$_SERVER['HTTP_X_KOSHOP_EXPECTED_BUYER_ID']='42';
$action='context';$c=new FixtureContextChat($unboundRaw);$c->id=2;$hash='unbound-fixture';$sessionRateKey='fixture';$id=2;
$GLOBALS['fixtureVerifiedIdentity']=['id'=>'43'];
try{eval($contextBranch);throw new RuntimeException('Wrong asserted profile bound a previously unbound chat');}
catch(CapturedStartResponse $e){checkOwnership($e->status===403&&($e->payload['code']??null)==='CHAT_IDENTITY_MISMATCH','Provider/profile mismatch must precede session binding');}
checkOwnership($contextDb->query('SELECT chat_variables FROM lh_chat WHERE id=2')->fetchColumn()===$unboundRaw,'Unmatched account must not bind an unbound chat');
$_GET=[];unset($_SERVER['HTTP_X_KOSHOP_EXPECTED_BUYER_ID']);
echo "PASS actual buyer identity-only gate with no unrelated order metadata dependency.\n";



function verifyOrderBinding(PDO $db): void {
    $db->exec('CREATE TEMPORARY TABLE lh_chat (id INTEGER PRIMARY KEY, hash VARCHAR(80) NOT NULL, chat_variables TEXT, identifier TEXT)');
    $legacy='koshop:'.base64_encode(json_encode(['koshop_user_id'=>'','koshop_identity_verified'=>0,'keep'=>'legacy']));
    $insert=$db->prepare('INSERT INTO lh_chat(id,hash,chat_variables,identifier) VALUES(?,?,?,?)');
    $raw=json_encode(['koshop_user_id'=>'','koshop_starred'=>1,'koshop_buyer_read_message_id'=>32]);
    $insert->execute([1,'fixture-hash',$raw,$legacy]);
    $first=(object)['id'=>1,'chat_variables'=>$raw];
    $stale=(object)['id'=>1,'chat_variables'=>$raw];
    $result=koshopPublicBindOrderIdentity($db,$first,'fixture-hash',['id'=>'42']);
    checkOwnership($result['id']==='42' && $result['variables']['koshop_starred']===1, 'Verified first account binds without replacing unrelated fields');
    $second=koshopPublicBindOrderIdentity($db,$stale,'fixture-hash',['id'=>'43']);
    checkOwnership($second['id']==='', 'A stale second buyer may not rebind the conversation');
    $row=$db->query('SELECT chat_variables,identifier FROM lh_chat WHERE id=1')->fetch(PDO::FETCH_ASSOC);
    $v=json_decode($row['chat_variables'],true);$old=json_decode(base64_decode(substr($row['identifier'],7)),true);
    checkOwnership($v['koshop_user_id']==='42' && $old['koshop_user_id']==='42' && $old['keep']==='legacy', 'Legacy identity must match the current binding');
    $v['koshop_buyer_read_message_id']=99;$v['koshop_pinned']=1;
    $db->prepare('UPDATE lh_chat SET chat_variables=? WHERE id=1')->execute([json_encode($v)]);
    $count=koshopPublicBindOrderIdentity($db,$first,'fixture-hash',['id'=>'42'],3);
    checkOwnership($count['variables']['koshop_order_count']===3 && $count['variables']['koshop_buyer_read_message_id']===99
        && $count['variables']['koshop_pinned']===1, 'Order summary must merge against current chat variables');
    $denied=koshopPublicBindOrderIdentity($db,$stale,'fixture-hash',['id'=>'43'],8);
    checkOwnership($denied['id']==='' && $denied['variables']['koshop_order_count']===3, 'Different account cannot update order summary');
    $guest=koshopPublicBindOrderIdentity($db,$stale,'fixture-hash',null);
    checkOwnership($guest['id']==='' && $guest['variables']['koshop_user_id']==='42', 'No credentials must not grant or remove verified identity');
    $insert->execute([2,'fixture-hash',json_encode(['koshop_user_id'=>'42']),'koshop:'.base64_encode(json_encode(['koshop_user_id'=>'43']))]);
    $conflict=koshopPublicBindOrderIdentity($db,(object)['id'=>2,'chat_variables'=>''],'fixture-hash',['id'=>'42']);
    checkOwnership($conflict['id']==='', 'Contradictory legacy and current account metadata must deny order access');
    try {
        koshopPublicBindOrderIdentity($db,$first,'revoked-hash',['id'=>'42']);
        throw new RuntimeException('Invalid session must not bind an account');
    } catch(KoshopPublicIdempotencyException $e) { checkOwnership($e->httpStatus===403,'Invalid session must return 403'); }
    $locked = new class {
        public int $id=1;
        public function setState(array $row): void {}
    };
    $db->beginTransaction();
    try {
        koshopPublicReplyAuthorizer($locked,'fixture-hash','43')($db);
        throw new RuntimeException('Order card must recheck the same bound account under the send lock');
    } catch(KoshopPublicIdempotencyException $e) {
        checkOwnership($e->httpStatus===403,'Order card for different account must fail closed');
    } finally { $db->rollBack(); }
    $db->beginTransaction();
    try { koshopPublicReplyAuthorizer($locked,'fixture-hash','42')($db); }
    finally { $db->rollBack(); }
    echo 'PASS locked order identity binding and stale-context preservation (' . $db->getAttribute(PDO::ATTR_DRIVER_NAME) . ')' . PHP_EOL;
}
verifyOrderBinding(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]));
if (getenv('KOSHOP_TEST_BUYER_READ_MYSQL') === '1') {
    // Use only an isolated CI fixture and a connection-local temporary table.
    $db = new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',
        [PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]);
    verifyOrderBinding($db);
}
checkOwnership(substr_count($publicSource,'koshopPublicBindOrderIdentity(')===5, 'Context, order listing, and order card must bind/check verified identity');
checkOwnership(strpos($publicSource,'koshopPublicReplyAuthorizer($c,$hash,$verifiedOrderUserId)')!==false, 'Order card must recheck identity before returning cached or new response');

foreach ([null,'',false,42.0,' 42','042','18446744073709551616'] as $invalid){
    $raw=json_encode(['status_code'=>0,'data'=>['id'=>$invalid,'user'=>['id'=>'42']]],JSON_PRESERVE_ZERO_FRACTION);
    checkOwnership(koshopPublicIdentityIdFromResponse(200,$raw)===null,'Explicit invalid authoritative buyer ID cannot fall back to nested identity');
}
checkOwnership(koshopPublicIdentityIdFromResponse(200,'{"status_code":0,"data":{"id":18446744073709551615}}')==='18446744073709551615','Exact maximum native identity remains valid');
checkOwnership(koshopPublicIdentityIdFromResponse(200,'{"status_code":0,"data":{"id":18446744073709551616}}')===null,'Overflow native identity fails closed');
checkOwnership(koshopPublicCanonicalIdentity('18446744073709551616')===null,'Legacy identity overflow cannot bind order scope');
echo "PASS exact native buyer identity and no explicit-id fallback.\n";

class BuyerIdentityFaultDb extends PDO{
    public string $fault='';
    public function __construct(){
        parent::__construct('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]);
        $this->setAttribute(PDO::ATTR_STATEMENT_CLASS,[BuyerIdentityFaultStatement::class,[$this]]);
    }
    public function prepare(string $query,array $options=[]):PDOStatement|false{
        if($this->fault==='prepare-false'&&str_starts_with($query,'SELECT * FROM lh_chat'))return false;
        return parent::prepare($query,$options);
    }
}
class BuyerIdentityFaultStatement extends PDOStatement{
    protected function __construct(private BuyerIdentityFaultDb $db){}
    public function execute(?array $params=null):bool{
        if($this->db->fault==='read-false'&&str_starts_with($this->queryString,'SELECT * FROM lh_chat'))return false;
        if($this->db->fault==='write-false'&&str_starts_with($this->queryString,'UPDATE lh_chat SET'))return false;
        return parent::execute($params);
    }
    public function fetch(int $mode=PDO::FETCH_DEFAULT,int $cursorOrientation=PDO::FETCH_ORI_NEXT,int $cursorOffset=0):mixed{
        if($this->db->fault==='fetch-error'&&str_starts_with($this->queryString,'SELECT * FROM lh_chat'))return false;
        return parent::fetch($mode,$cursorOrientation,$cursorOffset);
    }
    public function errorCode():?string{
        if($this->db->fault==='fetch-error'&&str_starts_with($this->queryString,'SELECT * FROM lh_chat'))return 'HY000';
        return parent::errorCode();
    }
}
$identityDb=new BuyerIdentityFaultDb();
$identityDb->exec('CREATE TABLE lh_chat(id INTEGER PRIMARY KEY,hash TEXT,chat_variables TEXT)');
$initial='{"koshop_user_id":"","koshop_identity_verified":0,"label":"preserved"}';
$identityDb->prepare('INSERT INTO lh_chat VALUES(7,?,?)')->execute(['fixture-identity',$initial]);
$identityChat=(object)['id'=>7,'chat_variables'=>$initial];
foreach(['read-false','fetch-error','prepare-false','write-false'] as $fault){
    $identityDb->fault=$fault;
    try{koshopPublicBindOrderIdentity($identityDb,$identityChat,'fixture-identity',['id'=>'42']);throw new RuntimeException('Unverified identity SQL operation returned success');}
    catch(KoshopPublicIdempotencyException $e){checkOwnership($e->httpStatus===503,'Identity storage failure must not masquerade as invalid credentials or binding success');}
    $identityDb->fault='';
    checkOwnership($identityDb->query('SELECT chat_variables FROM lh_chat WHERE id=7')->fetchColumn()===$initial,'Failed binding must preserve durable identity and metadata');
}
$bound=koshopPublicBindOrderIdentity($identityDb,$identityChat,'fixture-identity',['id'=>'42']);
checkOwnership($bound['id']==='42'&&$bound['variables']['label']==='preserved','Verified retry binds once and preserves metadata');
try{koshopPublicBindOrderIdentity($identityDb,$identityChat,'wrong-fixture',['id'=>'42']);throw new RuntimeException('Wrong verified hash accepted');}
catch(KoshopPublicIdempotencyException $e){checkOwnership($e->httpStatus===403,'Actual invalid credential remains distinct from storage failure');}
foreach(['18446744073709551616','99999999999999999999999999',true,0,'01'] as $invalid){
    checkOwnership(koshopPublicStartIdentityStatus('Bearer synthetic',['id'=>$invalid])===503,'Invalid native identity cannot authorize start');
}
checkOwnership(koshopPublicStartIdentityStatus('Bearer synthetic',['id'=>'18446744073709551615'])===200,'Valid exact uint64 start identity remains compatible');
echo "PASS identity storage failures and exact native start identity.\n";
