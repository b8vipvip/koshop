<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/auth.php';

function checkAuth(bool $condition, string $message): void {
    if (!$condition) {
        throw new RuntimeException($message);
    }
}

$missing = koshopChatApiAuthError(false, 'Bearer secret');
checkAuth($missing !== null && $missing['status'] === 503, 'Missing server token must fail closed with 503.');

$blank = koshopChatApiAuthError('   ', 'Bearer secret');
checkAuth($blank !== null && $blank['status'] === 503, 'Blank server token must fail closed with 503.');

$missingHeader = koshopChatApiAuthError('secret', '');
checkAuth($missingHeader !== null && $missingHeader['status'] === 401, 'Missing Authorization must return 401.');

$wrongToken = koshopChatApiAuthError('secret', 'Bearer wrong');
checkAuth($wrongToken !== null && $wrongToken['status'] === 401, 'Wrong token must return 401.');

$validToken = koshopChatApiAuthError('secret', 'Bearer secret');
checkAuth($validToken === null, 'Exact Bearer token must be accepted.');

echo "PASS chat API auth: missing/blank fail closed; missing/wrong token rejected; valid token accepted.\n";

require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/message-page-request.php';
class CapturedSellerBoundary extends RuntimeException {
    public function __construct(public int $status){parent::__construct('captured seller boundary');}
}
function out($payload,$status=200){throw new CapturedSellerBoundary($status);}
$source=file_get_contents(dirname(__DIR__,3).'/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php');
$admissionStart=strpos($source,'function koshopSellerRouteAdmission(');
$start=strpos($source,'$routeAdmission=koshopSellerRouteAdmission(',$admissionStart);
$end=strpos($source,'function koshopBeijingDate',$start);
checkAuth($admissionStart!==false&&$start>$admissionStart,'Actual method admission helper must precede route ID setup');
checkAuth(strpos($source,'$authError = koshopChatApiAuthError(')<$admissionStart,'Shared API token must be checked first');
eval(substr($source,$admissionStart,$start-$admissionStart));
$_SERVER['REQUEST_METHOD']='GET';
checkAuth($start!==false&&$end>$start,'Seller route ID setup must be available');
$setup=substr($source,$start,$end-$start);
foreach ([true,null,0,-1,1.2,[],['1'],'01','1e2','1.0',' 1',"1\n",(string)PHP_INT_MAX.'0'] as $invalid){
    $Params=['user_parameters_unordered'=>['action'=>'messages','id'=>$invalid]];
    eval($setup);
    checkAuth($id===null,'Malformed seller chat ID must not alias a target: '.json_encode($invalid));
}
foreach ([1,'1',PHP_INT_MAX,(string)PHP_INT_MAX] as $valid){
    $Params=['user_parameters_unordered'=>['action'=>'messages','id'=>$valid]];
    eval($setup);
    checkAuth($id===(int)$valid,'Exact seller chat ID remains available');
}
foreach (['health','unread','conversations'] as $actionName){
    $Params=['user_parameters_unordered'=>['action'=>$actionName,'id'=>['invalid']]];
    eval($setup);
    checkAuth($id===0,'List and health cannot acquire a chat target');
}
$guardStart=strpos($source,'if ($id === null)');$guardEnd=strpos($source,'function body(',$guardStart);
checkAuth($guardStart!==false&&$guardEnd>$guardStart,'Invalid ID guard must precede ORM');
$id=null;
try{eval(substr($source,$guardStart,$guardEnd-$guardStart));throw new RuntimeException('Malformed ID was accepted');}
catch(CapturedSellerBoundary $e){checkAuth($e->status===404,'Invalid ID retains not-found response');}
echo "PASS exact seller route ID before ORM.\n";

$bodyStart=strpos($source,'function body(');$bodyEnd=strpos($source,'function koshopSafeProp',$bodyStart);
checkAuth($bodyStart!==false&&$bodyEnd>$bodyStart,'Seller JSON decoder exists');
eval(str_replace("'php://input'",'$GLOBALS["fixtureBodyPath"]',substr($source,$bodyStart,$bodyEnd-$bodyStart)));
$GLOBALS['fixtureBodyPath']=tempnam(sys_get_temp_dir(),'koshop-seller-json-');
try{
    foreach(['{bad','null','42','[]','true','[{"content":"x"}]','{"content":"x"} trailing'] as $invalid){
        file_put_contents($GLOBALS['fixtureBodyPath'],$invalid);
        try{body();throw new RuntimeException('Invalid seller JSON accepted');}
        catch(CapturedSellerBoundary $e){checkAuth($e->status===400,'Invalid JSON must return 400');}
    }
    foreach(['',' ','{}'] as $empty){
        file_put_contents($GLOBALS['fixtureBodyPath'],$empty);
        checkAuth(body()===[],'Empty body compatibility');
    }
    $valid='{"content":"买家","productId":18446744073709551615}';
    file_put_contents($GLOBALS['fixtureBodyPath'],$valid);
    checkAuth(body(strlen($valid))===['content'=>'买家','productId'=>'18446744073709551615'],'Exact byte limit and native ID precision');
    try{body(strlen($valid)-1);throw new RuntimeException('Oversized seller JSON accepted');}
    catch(CapturedSellerBoundary $e){checkAuth($e->status===413,'Oversize retains 413');}
    file_put_contents($GLOBALS['fixtureBodyPath'],'{"requestId":18446744073709551615}');
    try{body();throw new RuntimeException('Numeric uint64 request token accepted');}
    catch(CapturedSellerBoundary $e){checkAuth($e->status===400,'Unquoted large numeric token must not become a string key');}
    file_put_contents($GLOBALS['fixtureBodyPath'],'{"requestId":"18446744073709551615"}');
    checkAuth(body()['requestId']==='18446744073709551615','Explicitly quoted legacy decimal request token remains exact');
    $textStart=strpos($source,"if (\$action === 'messages' && \$_SERVER['REQUEST_METHOD'] === 'POST') {");
    $textEnd=strpos($source,'$sellerName = koshopOperatorDisplayName',$textStart);
    checkAuth($textStart!==false&&$textEnd>$textStart,'Actual seller text request validation exists');
    $textRoute=substr($source,$textStart,$textEnd-$textStart).'}';
    $action='messages';$_SERVER['REQUEST_METHOD']='POST';
    foreach([true,1,1.2,[],['x'],null,'','  '] as $invalid){
        file_put_contents($GLOBALS['fixtureBodyPath'],json_encode(['requestId'=>'fixture-request-12345','content'=>$invalid]));
        try{eval($textRoute);throw new RuntimeException('Nontext seller message accepted');}
        catch(CapturedSellerBoundary $e){checkAuth($e->status===422,'Invalid content must return 422 before dispatch');}
    }
    file_put_contents($GLOBALS['fixtureBodyPath'],json_encode(['requestId'=>'fixture-request-12345','content'=>'  fixture text  ']));
    eval($textRoute);checkAuth($content==='fixture text','Valid text compatibility');
}finally{@unlink($GLOBALS['fixtureBodyPath']);}
echo "PASS bounded seller JSON and typed text validation.\n";
function koshopRequireIdempotencyKey($value){return $value;}

require __DIR__ . '/json-response-boundary.php';
