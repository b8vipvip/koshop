<?php
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/identity.php';
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-buyer-api.php';
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-idempotency.php';

function buyerApiCheck($condition,$message){if(!$condition){fwrite(STDERR,$message.PHP_EOL);exit(1);}}


// Buyer identity must be sourced from the authenticated /api/v1/me response,
// never from a browser-supplied expectedBuyerId or a stale nested alias.
$profileResponse=json_encode(array('status_code'=>0,'data'=>array('id'=>42)),JSON_UNESCAPED_UNICODE);
buyerApiCheck(koshopPublicIdentityIdFromResponse(200,$profileResponse)==='42','A successful /api/v1/me profile must yield its authoritative buyer ID.');
buyerApiCheck(koshopPublicIdentityIdFromDecoded(array('status_code'=>0,'data'=>array('user'=>array('id'=>'42'))))==='42','A legacy nested user ID may be used only when the authoritative profile ID is absent.');
buyerApiCheck(koshopPublicIdentityIdFromDecoded(array('status_code'=>0,'data'=>array('id'=>'bad','user'=>array('id'=>'42'))))===null,'An invalid authoritative profile ID must not be replaced by a nested alias.');
buyerApiCheck(koshopPublicIdentityIdFromDecoded(array('status_code'=>401,'data'=>array('id'=>42)))===null,'Business-level authentication failure must not yield a buyer identity.');
buyerApiCheck(koshopPublicIdentityIdFromResponse(503,$profileResponse)===null,'An upstream HTTP failure must not yield a buyer identity.');
buyerApiCheck(koshopPublicBuyerBearer("  Bearer token-42 \t")==='Bearer token-42','Optional HTTP whitespace around a valid bearer token must normalize safely.');
buyerApiCheck(koshopPublicBuyerBearer("Bearer bad\n")===null,'Control bytes in a bearer token must be rejected.');
buyerApiCheck(koshopPublicStartIdentityStatus('',null)===200,'A genuinely credential-free guest may start a chat.');
buyerApiCheck(koshopPublicStartIdentityStatus('Bearer token-42',array('id'=>'42'))===200,'A verified bearer identity may start its bound chat.');
buyerApiCheck(koshopPublicStartIdentityStatus('Bearer token-42',null)===503,'An authenticated but unverified buyer must not silently fall back to guest.');
buyerApiCheck(koshopPublicStartIdentityStatus("Bearer bad\n",null)===401,'A malformed supplied bearer token must be rejected.');
buyerApiCheck(!koshopPublicBoundBuyerMismatch(array('id'=>'42'),array('id'=>'42')),'The same verified buyer may resume the bound conversation.');
buyerApiCheck(koshopPublicBoundBuyerMismatch(array('id'=>'43'),array('id'=>'42')),'A different verified buyer must not take over an existing conversation.');
buyerApiCheck(!koshopPublicBoundBuyerMismatch(array('id'=>''),array('id'=>'42')),'An unverified guest must not be misclassified as a verified identity mismatch.');
buyerApiCheck(koshopPublicOrderUserId(array(),array('id'=>'42'))==='42','An empty guest identity may be bound once to the verified buyer.');
buyerApiCheck(koshopPublicOrderUserId(array('koshop_user_id'=>'42'),array('id'=>'42'))==='42','The same verified buyer retains order access.');
buyerApiCheck(koshopPublicOrderUserId(array('koshop_user_id'=>'43'),array('id'=>'42'))==='','A different buyer must not inherit the conversation order scope.');
buyerApiCheck(koshopPublicOrderUserId(array('koshop_user_id'=>'invalid'),array('id'=>'42'))==='','Malformed stored buyer identity must fail closed.');
buyerApiCheck(koshopPublicOrderUserId(array('koshop_user_id'=>'42'),array('id'=>''))==='','A missing verified buyer identity must not grant order scope.');
try{koshopPublicRequireVerifiedIdentityResponse(array('status'=>401,'raw'=>''));buyerApiCheck(false,'Expired account token must be denied.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===401,'Expired account token must preserve HTTP 401.');}
try{koshopPublicRequireVerifiedIdentityResponse(array('status'=>200,'raw'=>'{"status_code":403,"data":null}'));buyerApiCheck(false,'Business-level identity denial must be preserved.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===403,'Business-level identity denial must preserve HTTP 403.');}
try{koshopPublicRequireVerifiedIdentityResponse(array('status'=>200,'raw'=>'{"status_code":0,"data":[]}'));buyerApiCheck(false,'Malformed profile must remain unavailable.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===503,'Malformed profile must return retryable HTTP 503.');}

$validProduct=array('id'=>42,'slug'=>'verified-product','title'=>array('zh-CN'=>'权威商品标题'),'price_amount'=>'12.50','images'=>array('/uploads/product.jpg'));
$raw=json_encode(array('status_code'=>0,'data'=>$validProduct),JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);
$card=koshopPublicBuyerProductCardFromResponse('verified-product','42',200,$raw);
buyerApiCheck(is_array($card)&&$card['productId']==='42'&&$card['title']==='权威商品标题'&&$card['price']==='12.50','Public slug response must create a card from authoritative public product fields.');
buyerApiCheck(koshopPublicBuyerProductCardFromResponse('other-slug','42',200,$raw)===null,'Mismatched slug must be rejected.');
buyerApiCheck(koshopPublicBuyerProductCardFromResponse('verified-product','43',200,$raw)===null,'Mismatched product ID must be rejected.');
buyerApiCheck(koshopPublicBuyerProductCardFromResponse('verified-product','42',404,'')===null,'Unpublished or missing public product must be rejected.');
buyerApiCheck(koshopPublicBuyerProductCardFromResponse('verified-product','42',200,'{\"status_code\":404,\"data\":null}')===null,'Dujiao business-level 404 must remain a missing product.');
buyerApiCheck(koshopPublicBuyerProductCardFromResponse('verified-product','42',503,'')===null,'Unavailable public product must not produce a card.');
buyerApiCheck(koshopPublicProductSlug('../admin/products/42')===null&&koshopPublicProductSlug('verified-product')==='verified-product','Product slug path traversal must be rejected.');

$buyerOrder=array('order_no'=>'KS202612280001','status'=>'paid','currency'=>'CNY','total_amount'=>'12.50','created_at'=>'2026-12-28T10:00:00+08:00','items'=>array(array('title'=>array('zh-CN'=>'测试商品'))));
$orderRaw=json_encode(array('status_code'=>0,'data'=>$buyerOrder),JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES);
$order=koshopPublicBuyerOrderDetailFromResponse('KS202612280001',200,$orderRaw);
buyerApiCheck(is_array($order)&&$order['id']==='KS202612280001'&&$order['orderNo']==='KS202612280001'&&$order['amount']==='12.50','Buyer order detail must use exact order number and native amount.');
buyerApiCheck(koshopPublicBuyerOrderDetailFromResponse('KS202612280002',200,$orderRaw)===null,'Mismatched order number must be rejected.');
buyerApiCheck(koshopPublicBuyerOrderDetailFromResponse('KS202612280001',404,'')===null,'A missing own order must be indistinguishable from an absent order.');
try{koshopPublicBuyerOrderDetailFromResponse('KS202612280001',403,'');buyerApiCheck(false,'HTTP 403 must be denied.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===403,'HTTP 403 must remain a denial.');}
try{koshopPublicBuyerOrderDetailFromResponse('KS202612280001',200,'{"status_code":401,"data":[]}');buyerApiCheck(false,'Business 401 must be denied.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===401,'Business 401 must remain a denial.');}
buyerApiCheck(koshopPublicOrderNo('../admin/orders')===null&&koshopPublicOrderNo('KS202612280001')==='KS202612280001','Order number must be path-safe.');
buyerApiCheck(koshopPublicCardIntent(array('koshopType'=>'order_card','orderId'=>'KS202612280001'))===array('type'=>'order_card','id'=>'KS202612280001'),'Opaque order number must survive card intent normalization.');

$summary=koshopPublicBuyerOrderSummary($buyerOrder);
buyerApiCheck($summary['id']===$buyerOrder['order_no']&&$summary['productTitle']==='测试商品','Buyer order list must use order_no as the opaque card key.');
buyerApiCheck(koshopPublicBuyerOrderSummary(array('id'=>42,'user_id'=>7))===null,'An order without the authenticated user order_no contract must be rejected.');
$pageRows=array_fill(0,30,$buyerOrder);
$pageRaw=json_encode(array('status_code'=>0,'data'=>$pageRows,'pagination'=>array('page'=>1,'page_size'=>30,'total'=>31)));
$page=koshopPublicDujiaoOrderPage(200,$pageRaw,1,30);
buyerApiCheck(is_array($page)&&count($page['rows'])===30&&$page['nextPage']===2,'Buyer-scoped pagination must preserve upstream page boundaries.');
$shortRaw=json_encode(array('status_code'=>0,'data'=>array_slice($pageRows,0,29),'pagination'=>array('page'=>1,'page_size'=>30,'total'=>31)));
buyerApiCheck(koshopPublicDujiaoOrderPage(200,$shortRaw,1,30)===null,'Short upstream page must not falsely signal exhaustion.');
$emptyRaw=json_encode(array('status_code'=>0,'data'=>array(),'pagination'=>array('page'=>1,'page_size'=>30,'total'=>0)));
buyerApiCheck(koshopPublicDujiaoOrderPage(200,$emptyRaw,1,30)===array('rows'=>array(),'nextPage'=>null),'A verified empty buyer order page remains distinct from unavailable.');
try{koshopPublicBuyerOrderPageFromResponse(200,'{"status_code":401,"data":null}',1,30);buyerApiCheck(false,'Business-level expired JWT must not be treated as unavailable.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===401,'Business-level expired JWT must return 401.');}
try{koshopPublicBuyerOrderPageFromResponse(200,'{"status_code":403,"data":null}',1,30);buyerApiCheck(false,'Business-level forbidden order page must not be treated as unavailable.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===403,'Business-level forbidden order page must return 403.');}
try{koshopPublicBuyerOrderPageFromResponse(503,'unavailable',1,30);buyerApiCheck(false,'Unavailable page must remain retryable.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===503,'Unavailable page must remain 503.');}
try{koshopPublicBuyerOrderPageFromResponse(200,'{"status_code":404,"data":null}',1,30);buyerApiCheck(false,'A missing order-list route must not fabricate an empty list.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===503,'A missing order-list route must remain retryable/unavailable.');}

try{koshopPublicBuyerOrderDetailFromResponse('KS202612280001',502,'bad gateway');buyerApiCheck(false,'An upstream error must not masquerade as an absent order.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===503,'Upstream detail failures must be retryable.');}


$old=$_SERVER['HTTP_AUTHORIZATION']??null;
try{
    $_SERVER['HTTP_AUTHORIZATION']='Bearer user-jwt';
    buyerApiCheck(koshopPublicBuyerAuthorization()==='Bearer user-jwt','Order API must use the current buyer JWT.');
    $_SERVER['HTTP_AUTHORIZATION']='';
    try{koshopPublicBuyerAuthorization();buyerApiCheck(false,'Missing buyer JWT must fail closed.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===401,'Missing buyer JWT must return 401.');}
    $_SERVER['HTTP_AUTHORIZATION']='Bearer bad'."\n";
    try{koshopPublicBuyerAuthorization();buyerApiCheck(false,'Malformed buyer JWT header must fail closed.');}catch(KoshopPublicIdempotencyException $e){buyerApiCheck($e->httpStatus===401,'Malformed buyer JWT must return 401.');}
}finally{if($old===null)unset($_SERVER['HTTP_AUTHORIZATION']);else $_SERVER['HTTP_AUTHORIZATION']=$old;}

$source=file_get_contents(__DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php');
buyerApiCheck(strpos($source,'DUJIAO_ADMIN_TOKEN')===false,'Public LHC endpoint must not reference a global admin token.');
buyerApiCheck(strpos($source,'/api/v1/admin/orders')===false&&strpos($source,'/api/v1/admin/products')===false,'Public LHC endpoint must not call admin order/product routes.');
buyerApiCheck(strpos($source,'koshopPublicBuyerOrders(')!==false&&strpos($source,'koshopPublicBuyerOrderByNo(')!==false,'Buyer order routes must use the JWT-scoped API helper.');
buyerApiCheck(strpos($source,'koshopPublicProductSlug($product[\'slug\']??null)')!==false,'Startup product context must carry a normalized product slug.');

$startAt=strpos($source,"if(\$action==='start')");
$startEnd=strpos($source,'// Native nonthrowing fetch treats',$startAt);
$startHandler=$startAt!==false&&$startEnd>$startAt?substr($source,$startAt,$startEnd-$startAt):'';
buyerApiCheck(strpos($startHandler,'koshopVerifyBuyerIdentity()')!==false,'Chat start must derive identity from the authenticated account API.');
buyerApiCheck(strpos($startHandler,"array_key_exists('expectedBuyerId',\$b)")!==false
    &&strpos($startHandler,'hash_equals($verifiedUserId,$expectedBuyer)')!==false,
    'A supplied expectedBuyerId must exactly match the server-verified account ID.');
echo "PASS public buyer JWT order isolation and public slug product-card policy.".PHP_EOL;
