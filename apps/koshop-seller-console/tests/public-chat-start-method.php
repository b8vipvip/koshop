<?php
ob_start();
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-request-guard.php';

function publicStartGuardCheck($condition, $message) {
    if (!$condition) {
        fwrite(STDERR, $message . PHP_EOL);
        exit(1);
    }
}

publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public') === 'start',
    'The bare public endpoint must remain a backwards-compatible start alias.');
publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public/?lang=zh') === 'start',
    'The bare public endpoint with query parameters must resolve to start.');
publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public/start') === 'start',
    'An explicit start route must resolve to start.');
publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public/(action)/send') === 'send',
    'Legacy action routes must remain supported.');
publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public/(action)/send-status') === 'send-status',
    'Public send-status reconciliation must resolve as an explicit action.');
publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public/not-a-real-action') === null,
    'Unknown routes must not fall back to start.');
publicStartGuardCheck(koshopPublicResolveAction(array('user_parameters_unordered' => array('action' => 'bogus')), '/index.php/koshopchat/public') === null,
    'Unknown explicit actions must be rejected instead of falling back to start.');
// Malformed or conflicting native routing parameters cannot create a
// chat by silently falling back to the backwards-compatible bare route.
foreach ([[],['start'],true,0,1,' ',' start','start ','START'] as $invalid) {
    foreach (['user_parameters','user_parameters_unordered'] as $key) {
        publicStartGuardCheck(koshopPublicResolveAction([$key=>['action'=>$invalid]], '/index.php/koshopchat/public')===null,
            'Malformed explicit action must not become start.');
        publicStartGuardCheck(koshopPublicResolveAction([$key=>['action'=>$invalid]], '/index.php/koshopchat/public/start')===null,
            'Malformed explicit action must not be overridden by the URL.');
    }
}
foreach ([
    [['user_parameters'=>['action'=>'start'],'user_parameters_unordered'=>['action'=>'send']], '/index.php/koshopchat/public'],
    [['user_parameters_unordered'=>['action'=>'start']], '/index.php/koshopchat/public/send'],
    [['user_parameters'=>['action'=>'send']], '/index.php/koshopchat/public/(action)/start'],
    [['user_parameters_unordered'=>['action'=>'start']], '/index.php/koshopchat/public/not-a-real-action'],
    [['user_parameters_unordered'=>'start'], '/index.php/koshopchat/public']
] as [$params,$uri]) publicStartGuardCheck(koshopPublicResolveAction($params,$uri)===null,'Conflicting/malformed route must fail closed.');
foreach ([null,false,''] as $missing) {
    // The LHC framework always assigns configured ordered parameters,
    // including missing values. Keep the actual bare start alias usable.
    publicStartGuardCheck(koshopPublicResolveAction(['user_parameters'=>['action'=>$missing],'user_parameters_unordered'=>['id'=>null,'hash'=>null]], '/index.php/koshopchat/public')==='start','Framework absent action retains bare start.');
    publicStartGuardCheck(koshopPublicResolveAction(['user_parameters'=>['action'=>$missing]], '/index.php/koshopchat/public/(action)/send')==='send','Framework absent action retains recognized legacy URL.');
    publicStartGuardCheck(koshopPublicResolveAction(['user_parameters'=>['action'=>$missing]], '/index.php/koshopchat/public/no-such-action')===null,'Absent action cannot override unknown explicit URL.');
}
publicStartGuardCheck(koshopPublicResolveAction(['user_parameters'=>[], 'user_parameters_unordered'=>['action'=>'send']], '/index.php/koshopchat/public')==='send','Legacy parameter-only action on bare endpoint stays valid.');
publicStartGuardCheck(koshopPublicResolveAction(['user_parameters'=>['action'=>'send'],'user_parameters_unordered'=>['action'=>'send']], '/index.php/koshopchat/public/(action)/send')==='send','Identical framework and URL action stays valid.');
publicStartGuardCheck(koshopPublicResolveAction(['user_parameters_unordered'=>['action'=>'send']], '/index.php')==='send','Rewritten front controller preserves valid parsed action.');
publicStartGuardCheck(koshopPublicStartMethodAllowed('POST'), 'POST must be allowed for start.');
foreach (array('GET', 'HEAD', 'OPTIONS', 'DELETE', 'PUT') as $method) {
    publicStartGuardCheck(!koshopPublicStartMethodAllowed($method), $method . ' must not create a chat.');
}


class CapturedInvalidBody extends RuntimeException {
    public int $status;
    public function __construct(int $status) { parent::__construct('captured request body error'); $this->status = $status; }
}
function pout($payload, $status = 200) { throw new CapturedInvalidBody((int)$status); }

// Evaluate the exact request decoder, replacing only the input stream with
// an isolated fixture file. No endpoint or real guest chat is created.
$publicSource = file_get_contents(__DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php');
$startActionOffset = strpos($publicSource, "if(\$action==='start')");
$startActionEnd = strpos($publicSource, '// Native nonthrowing fetch treats', $startActionOffset);
publicStartGuardCheck($startActionOffset !== false && $startActionEnd !== false, 'Public chat start handler must remain identifiable.');
$startActionSource = substr($publicSource, $startActionOffset, $startActionEnd - $startActionOffset);
publicStartGuardCheck(strpos($startActionSource, '$c->user_id=0;') !== false
    && strpos($startActionSource, '$c->user_id=1;') === false,
    'New buyer conversations must remain unassigned so mapped department operators can receive them.');
publicStartGuardCheck(strpos($startActionSource, '$c->lsync=$c->time;') !== false,
    'New buyer sessions must initialize LHC last-sync time so active visitors appear in the online inbox.');
$touchCall = strpos($publicSource, 'koshopPublicTouchSession(ezcDbInstance::get(),$c,$hash);');
$sessionFetch = strpos($publicSource, 'erLhcoreClassModelChat::fetch($id,false,true)');
$sessionRate = strpos($publicSource, '$sessionRateKey=');
publicStartGuardCheck($touchCall !== false && $sessionFetch !== false && $sessionRate !== false
    && $touchCall > $sessionFetch && $touchCall < $sessionRate,
    'Authenticated buyer activity must refresh the online-presence lease after session validation and before actions.');
$decoderStart = strpos($publicSource, 'function pbody(');
$decoderEnd = strpos($publicSource, 'function ptext(', $decoderStart);
publicStartGuardCheck($decoderStart !== false && $decoderEnd !== false, 'Public JSON decoder must exist.');
$decoder = substr($publicSource, $decoderStart, $decoderEnd - $decoderStart);
eval(str_replace("'php://input'", '$GLOBALS["fixtureBodyPath"]', $decoder));
$GLOBALS['fixtureBodyPath'] = tempnam(sys_get_temp_dir(), 'koshop-json-');
try {
    foreach (['{bad', 'null', '42', 'true', '[]', '[{"name":"x"}]', '{"name":"x"} trailing'] as $invalid) {
        file_put_contents($GLOBALS['fixtureBodyPath'], $invalid);
        try {
            pbody();
            publicStartGuardCheck(false, 'Malformed or non-object JSON must be rejected rather than become an empty start request.');
        } catch (CapturedInvalidBody $error) {
            publicStartGuardCheck($error->status === 400, 'Malformed JSON must return 400.');
        }
    }
    foreach (['', '  ', '{}'] as $empty) {
        file_put_contents($GLOBALS['fixtureBodyPath'], $empty);
        publicStartGuardCheck(pbody() === [], 'Legacy empty POST and empty JSON object must remain supported.');
    }
    $valid = '{"name":"买家","product":{"id":2}}';
    file_put_contents($GLOBALS['fixtureBodyPath'], $valid);
    publicStartGuardCheck(pbody(strlen($valid)) === ['name'=>'买家','product'=>['id'=>2]], 'Valid object and exact byte limit must pass.');
    $large='{"product":{"id":18446744073709551615}}';
    file_put_contents($GLOBALS['fixtureBodyPath'],$large);
    publicStartGuardCheck(pbody()['product']['id']==='18446744073709551615','Native uint64 numeric request ID must remain exact');
    file_put_contents($GLOBALS['fixtureBodyPath'],'{"requestId":18446744073709551615}');
    try{pbody();publicStartGuardCheck(false,'Unquoted uint64 request token must not become a string');}
    catch(CapturedInvalidBody $error){publicStartGuardCheck($error->status===400,'Unquoted request ID retains 400');}
    file_put_contents($GLOBALS['fixtureBodyPath'],'{"requestId":"18446744073709551615"}');
    publicStartGuardCheck(pbody()['requestId']==='18446744073709551615','Quoted legacy decimal request ID is exact');
    file_put_contents($GLOBALS['fixtureBodyPath'],$valid);
    try {
        pbody(strlen($valid) - 1);
        publicStartGuardCheck(false, 'Oversized request must not be decoded.');
    } catch (CapturedInvalidBody $error) {
        publicStartGuardCheck($error->status === 413, 'Oversized request must retain 413.');
    }
} finally {
    @unlink($GLOBALS['fixtureBodyPath']);
}

echo "PASS public chat start method and unknown-route guards." . PHP_EOL;

$headerKey='HTTP_X_KOSHOP_CHAT_SESSION';
$fixture='synthetic-chat-session';
publicStartGuardCheck(koshopPublicSessionCredential(array(),array($headerKey=>$fixture))===$fixture,'Header-only session credential is accepted');
publicStartGuardCheck(koshopPublicSessionCredential(array('hash'=>$fixture),array())===$fixture,'Legacy query remains compatible');
publicStartGuardCheck(koshopPublicSessionCredential(array('hash'=>$fixture),array($headerKey=>$fixture))===$fixture,'Matching transitional credentials accepted');
foreach (array(
    array(array('hash'=>'other'),array($headerKey=>$fixture)),
    array(array('hash'=>$fixture),array($headerKey=>'')),
    array(array('hash'=>array($fixture)),array()),
    array(array(),array($headerKey=>array($fixture))),
    array(array(),array($headerKey=>"bad\nvalue")),
    array(array(),array($headerKey=>'one,two')),
    array(array(),array($headerKey=>str_repeat('x',129)))
) as [$query,$headers]) publicStartGuardCheck(koshopPublicSessionCredential($query,$headers)===null,'Bad or conflicting supplied credential must fail closed');
publicStartGuardCheck(koshopPublicSessionCredential(array(),array())===null,'Missing credential must fail closed');
publicStartGuardCheck(strpos($publicSource,'X-Koshop-Chat-Session')!==false&&strpos($publicSource,'koshopPublicSessionCredential($_GET,$_SERVER)')!==false,'Public endpoint and CORS must consume the header.');
echo "PASS chat session header, legacy compatibility and conflict rejection." . PHP_EOL;

// Evaluate the actual pre-dispatch guard, not just the action-method helper.
// Any invalid request must exit before reading even its session ID/credential.
$dispatchStart = strpos($publicSource, '$action=koshopPublicAction($Params);');
$dispatchEnd = strpos($publicSource, '$id=0;', $dispatchStart);
publicStartGuardCheck($dispatchStart !== false && $dispatchEnd !== false, 'Public dispatch must have a guard before session lookup.');
$dispatch = substr($publicSource, $dispatchStart, $dispatchEnd - $dispatchStart);
$actionFunctionStart=strpos($publicSource,'function koshopPublicAction(');
publicStartGuardCheck($actionFunctionStart!==false&&$dispatchStart>$actionFunctionStart,'Actual route resolver must exist');
eval(substr($publicSource,$actionFunctionStart,$dispatchStart-$actionFunctionStart));
$_SERVER['REQUEST_URI']='/index.php/koshopchat/public';
foreach ([
    ['user_parameters_unordered'=>['action'=>[]]],
    ['user_parameters_unordered'=>['action'=>true]],
    ['user_parameters'=>['action'=>'start'],'user_parameters_unordered'=>['action'=>'send']]
] as $Params) {
    $_SERVER['REQUEST_METHOD']='POST';
    try { eval($dispatch); publicStartGuardCheck(false,'Malformed action reached session/ORM boundary'); }
    catch(CapturedInvalidBody $error) { publicStartGuardCheck($error->status===404,'Malformed action returns 404 before session lookup'); }
}
foreach (['context'=>'GET','orders'=>'GET','messages'=>'GET','products'=>'GET','send-status'=>'GET','start'=>'POST','send'=>'POST','send-card'=>'POST','upload'=>'POST'] as $action => $method) {
    $Params=['user_parameters_unordered'=>['action'=>$action]];
    foreach (['HEAD','GET','POST','DELETE','PUT','PATCH','TRACE',''] as $candidate) {
        $_SERVER['REQUEST_METHOD']=$candidate;
        try {
            eval($dispatch);
            publicStartGuardCheck($candidate === $method, 'Unsupported method passed dispatch: '.$action.' '.$candidate);
        } catch (CapturedInvalidBody $error) {
            publicStartGuardCheck($candidate !== $method && $error->status === 405, 'Unsupported method must return 405 before session lookup: '.$action.' '.$candidate);
        }
    }
    if (function_exists('koshopPublicAllowedMethod')) publicStartGuardCheck(koshopPublicAllowedMethod($action) === $method, 'Supported action must preserve its deployed method: '.$action);
}
publicStartGuardCheck(koshopPublicAllowedMethod('unknown') === null, 'Unknown action has no method');
echo "PASS all public action methods before session lookup." . PHP_EOL;


// Run the actual ID/credential guard before the ORM is reachable.
$identityStart=strpos($publicSource,'$id=0;$hash=null;');
$identityEnd=strpos($publicSource,"try{if(\$action==='start')",$identityStart);
publicStartGuardCheck($identityStart!==false&&$identityEnd!==false,'Public identity guard must precede action dispatch');
$identityGuard=substr($publicSource,$identityStart,$identityEnd-$identityStart);
foreach ([null,0,-1,true,1.5,[],['1'],'0','01','1.0','1e2','1x',' 1',"1\n",(string)PHP_INT_MAX.'0'] as $invalid) {
    publicStartGuardCheck(koshopPublicCanonicalChatId($invalid)===null,'Malformed chat ID fails closed');
    $action='messages';$_GET=['id'=>$invalid];$_SERVER[$headerKey]=$fixture;
    try {
        eval($identityGuard);
        publicStartGuardCheck(false,'Invalid chat ID reached the ORM boundary');
    } catch(CapturedInvalidBody $error) {
        publicStartGuardCheck($error->status===403,'Invalid chat ID retains the existing forbidden response');
    }
}
foreach ([1,'1',PHP_INT_MAX,(string)PHP_INT_MAX] as $valid) {
    publicStartGuardCheck(koshopPublicCanonicalChatId($valid)===(int)$valid,'Exact positive ID remains valid');
    $action='messages';$_GET=['id'=>$valid];$_SERVER[$headerKey]=$fixture;
    eval($identityGuard);
    publicStartGuardCheck($id===(int)$valid&&$hash===$fixture,'Validated ID and header reach the ORM boundary');
}
$action='messages';$_GET=['id'=>'8'];unset($_SERVER[$headerKey]);
try {
    eval($identityGuard);
    publicStartGuardCheck(false,'Missing session hash reached the ORM boundary');
} catch(CapturedInvalidBody $error) {
    publicStartGuardCheck($error->status===403,'Missing credential remains forbidden');
}
$action='start';$_GET=['id'=>['invalid'],'hash'=>['invalid']];unset($_SERVER[$headerKey]);
eval($identityGuard);
publicStartGuardCheck($id===0&&$hash===null,'Start never reads an unrelated query chat identity');
echo "PASS canonical chat ID and credential before ORM lookup; start isolated." . PHP_EOL;

require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-idempotency.php';
function enforcePublicLimit(...$args){}
$sendStart=strpos($publicSource,"if(\$action==='send'){");
$sendEnd=strpos($publicSource,'$payloadHash=koshopPublicIdempotencyPayloadHash',$sendStart);
publicStartGuardCheck($sendStart!==false&&$sendEnd>$sendStart,'Actual buyer text validation exists');
$sendGuard=substr($publicSource,$sendStart,$sendEnd-$sendStart).'}';
$action='send';$_SERVER['REQUEST_METHOD']='POST';$sessionRateKey='fixture';
$GLOBALS['fixtureBodyPath']=tempnam(sys_get_temp_dir(),'koshop-buyer-text-');
try{
    foreach([true,1,1.2,[],['x'],null,'','  '] as $invalid){
        file_put_contents($GLOBALS['fixtureBodyPath'],json_encode(['requestId'=>'fixture-request-12345','content'=>$invalid]));
        try{eval($sendGuard);publicStartGuardCheck(false,'Nontext buyer content reached dispatch');}
        catch(CapturedInvalidBody $error){publicStartGuardCheck($error->status===422,'Invalid content returns 422');}
    }
    file_put_contents($GLOBALS['fixtureBodyPath'],json_encode(['requestId'=>'fixture-request-12345','content'=>str_repeat('x',12001)]));
    try{eval($sendGuard);publicStartGuardCheck(false,'Oversized buyer message reached dispatch');}
    catch(CapturedInvalidBody $error){publicStartGuardCheck($error->status===413,'Oversized text returns 413');}
    file_put_contents($GLOBALS['fixtureBodyPath'],json_encode(['requestId'=>'fixture-request-12345','content'=>'  fixture text  ']));
    eval($sendGuard);publicStartGuardCheck($content==='fixture text','Valid text behavior preserved');
}finally{@unlink($GLOBALS['fixtureBodyPath']);}
echo "PASS buyer typed text guard before send.\n";

$oldRequired=getenv('KOSHOP_BUYER_PENDING_PROTOCOL_REQUIRED');
try{
    foreach(['send','send-card','upload'] as $write){
        foreach([[],['HTTP_X_KOSHOP_CHAT_PENDING_PROTOCOL'=>['2']],['HTTP_X_KOSHOP_CHAT_PENDING_PROTOCOL'=>'02'],['HTTP_X_KOSHOP_CHAT_PENDING_PROTOCOL'=>'1']] as $headers)
            publicStartGuardCheck(koshopPublicBuyerPendingProtocolStatus($write,$headers,'2')===426,'Legacy or malformed write token must be rejected at rollout gate');
        publicStartGuardCheck(koshopPublicBuyerPendingProtocolStatus($write,['HTTP_X_KOSHOP_CHAT_PENDING_PROTOCOL'=>'2'],'2')===200,'Current protocol remains allowed');
        publicStartGuardCheck(koshopPublicBuyerPendingProtocolStatus($write,[],false)===200,'Unconfigured rollout gate keeps compatibility');
        publicStartGuardCheck(koshopPublicBuyerPendingProtocolStatus($write,[],'invalid')===503,'Malformed rollout config fails closed');
    }
    foreach(['start','messages','context','products','orders','send-status'] as $read)
        publicStartGuardCheck(koshopPublicBuyerPendingProtocolStatus($read,[],'2')===200,'Read/status/start remain available during upgrade');
    putenv('KOSHOP_BUYER_PENDING_PROTOCOL_REQUIRED=2');
    $Params=['user_parameters_unordered'=>['action'=>'send']];$_SERVER['REQUEST_METHOD']='POST';
    unset($_SERVER['HTTP_X_KOSHOP_CHAT_PENDING_PROTOCOL']);
    try{eval($dispatch);publicStartGuardCheck(false,'Legacy write reached session/ORM boundary');}
    catch(CapturedInvalidBody $e){publicStartGuardCheck($e->status===426,'Actual dispatch gate rejects old write before session lookup');}
    $_SERVER['HTTP_X_KOSHOP_CHAT_PENDING_PROTOCOL']='2';eval($dispatch);
    $Params=['user_parameters_unordered'=>['action'=>'send-status']];$_SERVER['REQUEST_METHOD']='GET';unset($_SERVER['HTTP_X_KOSHOP_CHAT_PENDING_PROTOCOL']);eval($dispatch);
    publicStartGuardCheck(strpos($publicSource,'X-Koshop-Chat-Pending-Protocol')!==false,'Public CORS declares protocol header');
}finally{
    if($oldRequired===false)putenv('KOSHOP_BUYER_PENDING_PROTOCOL_REQUIRED');else putenv('KOSHOP_BUYER_PENDING_PROTOCOL_REQUIRED='.$oldRequired);
    unset($_SERVER['HTTP_X_KOSHOP_CHAT_PENDING_PROTOCOL']);
}
echo "PASS buyer pending protocol rollout gate and old status reconciliation.\n";
