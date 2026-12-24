<?php
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-product-policy.php';

function publicProductCheck($condition, $message) {
    if (!$condition) {
        fwrite(STDERR, $message . PHP_EOL);
        exit(1);
    }
}

$valid = array(
    'id' => 42,
    'is_active' => true,
    'title' => array('zh-CN' => '权威商品标题', 'en' => 'Authoritative title'),
    'price_amount' => '12.50',
    'images' => array('/uploads/product.jpg'),
    'slug' => 'verified-product',
);
$card = koshopBuildVerifiedPublicProductCard('42', $valid);
publicProductCheck(is_array($card), 'An active authoritative product should produce a card.');
publicProductCheck($card['title'] === '权威商品标题', 'Card title must come from authoritative localized product data.');
publicProductCheck($card['price'] === '12.50', 'Card price must come from authoritative product data.');
publicProductCheck($card['cover'] === '/uploads/product.jpg', 'Card cover must come from authoritative product images.');
publicProductCheck($card['url'] === 'https://shop.cn12.vip/products/verified-product', 'Card URL must be built from the authoritative product slug.');
publicProductCheck($card['text'] === '[商品] 权威商品标题', 'Card text must be rebuilt from the verified title.');

$inactive = $valid;
$inactive['is_active'] = false;
publicProductCheck(koshopBuildVerifiedPublicProductCard('42', $inactive) === null, 'Unpublished products must not be sent.');
publicProductCheck(koshopBuildVerifiedPublicProductCard('43', $valid) === null, 'Mismatched product IDs must be rejected.');
$missingActive = $valid;
unset($missingActive['is_active']);
publicProductCheck(koshopBuildVerifiedPublicProductCard('42', $missingActive) === null, 'Missing active state must fail closed.');
$badPrice = $valid;
$badPrice['price_amount'] = '-1';
publicProductCheck(koshopBuildVerifiedPublicProductCard('42', $badPrice) === null, 'Negative prices must be rejected.');
$badTitle = $valid;
$badTitle['title'] = array();
publicProductCheck(koshopBuildVerifiedPublicProductCard('42', $badTitle) === null, 'Missing product title must be rejected.');
$unsafeImage = $valid;
$unsafeImage['images'] = array('javascript:alert(1)');
$unsafeCard = koshopBuildVerifiedPublicProductCard('42', $unsafeImage);
publicProductCheck($unsafeCard['cover'] === '', 'Unsafe image URLs must be omitted.');

echo "PASS public buyer product cards are rebuilt from authoritative active product data." . PHP_EOL;

require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-dujiao-policy.php';
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/identity.php';
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-idempotency.php';
foreach ([
    '{"status_code":403,"data":{"id":42,"is_active":true}}',
    '{"data":{"id":42,"is_active":true}}',
    '{"status_code":null,"data":[]}',
    '{"status_code":false,"data":[]}',
    '{"status_code":0}',
    '<html>',
] as $bad) {
    publicProductCheck(koshopPublicDujiaoResponseData(200,$bad)===null,'Malformed/logical error response must not be authoritative product or order data');
}
publicProductCheck(koshopPublicDujiaoResponseData(403,'{"status_code":0,"data":[]}')===null,'HTTP denial cannot be overridden by status code 0');
publicProductCheck(koshopPublicDujiaoResponseData(200,'{"status_code":0,"data":[]}')===[],'Explicit success empty list must remain valid');
$validResponse=json_encode(['status_code'=>0,'data'=>$valid]);
publicProductCheck(koshopBuildVerifiedPublicProductCard('42',koshopPublicDujiaoResponseData(200,$validResponse))!==null,'Normal product response must produce verified card');
publicProductCheck(koshopPublicDujiaoListData(['unexpected'=>true])===null && koshopPublicDujiaoListData([null])===null,'Malformed order list is not an empty result');
publicProductCheck(koshopPublicDujiaoListData(['items'=>[]])===[],'Explicit empty item wrapper is valid');
$publicSource=file_get_contents(__DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php');
// Execute the actual public Dujiao path with a synthetic bounded transport.
require_once __DIR__.'/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-upstream-budget.php';
$parseStart=strpos($publicSource,'function publicDujiaoData(');
$parseEnd=strpos($publicSource,'function publicDujiao(', $parseStart);
function fixturePublicBoundedResponse($url,$authorization,$timeout,$budget) {
    publicProductCheck($budget===KOSHOP_PUBLIC_ADMIN_RESPONSE_MAX_BYTES,'actual admin response budget');
    return $GLOBALS['fixtureDujiaoResponse'];
}
eval(str_replace(['publicDujiaoData(','koshopPublicFetchDujiaoResponse('],['fixtureActualResponse(','fixturePublicBoundedResponse('],substr($publicSource,$parseStart,$parseEnd-$parseStart)));
$oldBase=getenv('DUJIAO_API_BASE');$oldToken=getenv('DUJIAO_ADMIN_TOKEN');
try {
    putenv('DUJIAO_API_BASE=http://fixture.invalid');putenv('DUJIAO_ADMIN_TOKEN=synthetic');
    $GLOBALS['fixtureDujiaoResponse']=['status'=>200,'raw'=>'{"status_code":403,"data":{"id":42,"is_active":true}}'];
    publicProductCheck(fixtureActualResponse('/orders')===null,'Actual response parser must not use HTTP 200 business error as authoritative data');
    $GLOBALS['fixtureDujiaoResponse']=['status'=>200,'raw'=>'{"status_code":0,"data":[]}'];
    publicProductCheck(fixtureActualResponse('/orders')===[],'Actual successful empty response remains valid');
    $GLOBALS['fixtureDujiaoResponse']=null;
    publicProductCheck(fixtureActualResponse('/orders')===null,'Incomplete response is unavailable, never a successful empty result');
    publicProductCheck(fixtureActualResponse('/orders/9',[],true)===null,'Detail timeout must remain unavailable');
    $GLOBALS['fixtureDujiaoResponse']=['status'=>404,'raw'=>'not found'];
    publicProductCheck(fixtureActualResponse('/orders/9',[],true)===[]&&fixtureActualResponse('/orders/9')===null,'Only selected detail maps HTTP 404 to absent order');
} finally {
    if ($oldBase===false) putenv('DUJIAO_API_BASE');else putenv('DUJIAO_API_BASE='.$oldBase);
    if ($oldToken===false) putenv('DUJIAO_ADMIN_TOKEN');else putenv('DUJIAO_ADMIN_TOKEN='.$oldToken);
}
$start=strpos($publicSource,'function publicOrders(');$end=strpos($publicSource,'function savePublicCard(',$start);
function fixturePublicDujiao($path,$query){return $GLOBALS['fixtureOrderList'];}
function fixturePublicOrderDetail($path,$query,$allow404,$pageRequest=null) { $GLOBALS['fixtureDetailPaths'][]=$pageRequest===null?[$path,$query,$allow404]:[$path,$query,$allow404,$pageRequest];return $GLOBALS['fixtureOrderDetail']; }
eval(str_replace(['publicDujiao(','publicDujiaoData('],['fixturePublicDujiao(','fixturePublicOrderDetail('],substr($publicSource,$start,$end-$start)));
$GLOBALS['fixtureOrderList']=null;
try{
    publicOrders(['koshop_user_id'=>'42'],'42');
    throw new RuntimeException('An unavailable order API must not be treated as successful empty orders');
}catch(KoshopPublicIdempotencyException $e){
    publicProductCheck($e->httpStatus===503,'Unavailable upstream order list must yield explicit 503');
}
$GLOBALS['fixtureOrderList']=[];
publicProductCheck(publicOrders(['koshop_user_id'=>'42'],'42')===[],'Real empty order list remains successful');
$GLOBALS['fixtureOrderList']=[['id'=>10,'user_id'=>42,'order_no'=>'fixture-10'],['id'=>11,'user_id'=>0,'user'=>['id'=>42]],['id'=>12,'user_id'=>43]];
$orders=publicOrders(['koshop_user_id'=>'42'],'42');
publicProductCheck(count($orders)===1 && $orders[0]['id']==='10','Only exact current buyer owner may be returned');
publicProductCheck(strpos($publicSource,"koshopPublicDujiaoResponseData(\$response['status'],\$response['raw'])")!==false,'Actual product/order upstream path must validate response envelope');
echo "PASS public Dujiao product/order response contract, failure vs empty list and exact ownership." . PHP_EOL;

$GLOBALS['fixtureOrderList']=[
    ['id'=>20,'user_id'=>null,'user'=>['id'=>42]],
    ['id'=>21,'user_id'=>'','user'=>['id'=>42]],
    ['id'=>22,'user'=>['id'=>42]],
    ['id'=>23,'user_id'=>42,'user'=>['id'=>43]],
    ['id'=>24,'user_id'=>43,'user'=>['id'=>42]],
    ['id'=>25,'user'=>['id'=>null]],
];
$orders=publicOrders(['koshop_user_id'=>'42'],'42');
publicProductCheck(array_column($orders,'id')===['22','23'],'Present null user_id must not fall back to a nested owner; only missing direct field may use valid nested owner.');
echo "PASS explicit null order ownership cannot be replaced by nested identity." . PHP_EOL;

foreach ([['999999999999999999.99','999999999999999999.99'],['90071992547409.91','90071992547409.91'],['00012.5','12.50'],[12.5,'12.50'],[0,'0.00']] as [$amount,$expected]) {
    $fixture=$valid; $fixture['price_amount']=$amount;
    $actual=koshopBuildVerifiedPublicProductCard('42',$fixture);
    publicProductCheck(is_array($actual)&&$actual['price']===$expected,'Native decimal price must retain exact cents: '.$expected);
}
foreach (['1e309','1e2','3.141','1000000000000000000.00','-0.01',true,NAN,INF,1e13,1.234] as $amount) {
    $fixture=$valid; $fixture['price_amount']=$amount;
    publicProductCheck(koshopBuildVerifiedPublicProductCard('42',$fixture)===null,'Ambiguous or invalid money must fail closed.');
}
echo "PASS public product card preserves native decimal precision." . PHP_EOL;
$fixture=$valid; $fixture['price_amount']=null; $fixture['price']='1.00';
publicProductCheck(koshopBuildVerifiedPublicProductCard('42',$fixture)===null,'An explicitly invalid native price cannot fall back to another field.');

$GLOBALS['fixtureOrderList']=[
    ['id'=>31,'user_id'=>42,'total_amount'=>'999999999999999999.99'],
    ['id'=>32,'user_id'=>42,'total_amount'=>null,'amount'=>'0.00'],
    ['id'=>33,'user_id'=>42,'total_amount'=>'1e309'],
    ['id'=>34,'user_id'=>42,'amount'=>'12.5'],
    ['id'=>35,'user_id'=>42],
    ['id'=>36,'user_id'=>43,'total_amount'=>'5.00']
];
$orders=publicOrders(['koshop_user_id'=>'42'],'42');
publicProductCheck(array_column($orders,'id')===['31','32','33','34','35'],'Price display must preserve exact owner filtering');
publicProductCheck(array_column($orders,'amount')===['999999999999999999.99',null,null,'12.50',null],'Exact native order amounts must remain strings, unknown amounts never become zero');
echo "PASS public buyer order list exact money and explicit unknown." . PHP_EOL;

foreach (['/\\external.invalid/image','https://user:pass@external.invalid/image',"https://external.invalid/\nimage",'//external.invalid/image'] as $url) {
    $fixture=$valid; $fixture['images']=[$url];
    publicProductCheck(koshopBuildVerifiedPublicProductCard('42',$fixture)['cover']==='','Malformed native image URL must be inert.');
}
$fixture=$valid;$fixture['images']=['https://cdn.invalid/product%20cover.png'];
publicProductCheck(koshopBuildVerifiedPublicProductCard('42',$fixture)['cover']==='https://cdn.invalid/product%20cover.png','Native HTTP image URLs remain supported.');
echo "PASS public product image URL validation." . PHP_EOL;

// Native Go order ID is uint64. PHP must emit the exact decimal string even
// when JSON decoded it as a signed 64-bit integer (above browser safe integer).
$rawIds='{"status_code":0,"data":[{"id":9007199254740992,"user_id":42,"order_no":"KS-A","total_amount":"1.00"},{"id":9007199254740993,"user_id":42,"order_no":"KS-B","total_amount":"2.00"},{"id":18446744073709551615,"user_id":42,"order_no":"KS-C","total_amount":"3.00"},{"id":"01","user_id":42},{"id":4.2,"user_id":42},{"id":"18446744073709551616","user_id":42},{"id":12,"user_id":43}]}';
$GLOBALS['fixtureOrderList']=koshopPublicDujiaoListData(koshopPublicDujiaoResponseData(200,$rawIds));
$orders=publicOrders(['koshop_user_id'=>'42'],'42');
publicProductCheck(array_column($orders,'id')===['9007199254740992','9007199254740993','18446744073709551615'],'Buyer order IDs must preserve every native digit as strings and reject malformed/out-of-scope IDs.');
$encoded=json_encode($orders);
publicProductCheck(strpos($encoded,'"id":"9007199254740993"')!==false,'Browser JSON must not receive an unsafe numeric identifier.');
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/order-card.php';
$card=koshopNormalizePublicOrderCard(['orderId'=>'9007199254740993'],$orders);
publicProductCheck($card['orderId']==='9007199254740993'&&$card['orderNo']==='KS-B'&&$card['amount']==='2.00','Adjacent large IDs must select the intended verified order, never a rounded neighbor.');
echo "PASS exact native buyer order identifiers across PHP JSON and card lookup." . PHP_EOL;


$ctx=['koshop_user_id'=>'42'];
$GLOBALS['fixtureOrderDetail']=['id'=>'9999','user_id'=>42,'order_no'=>'ORDER-9999','items'=>[['product_title'=>['zh-CN'=>'fixture']]],'total_amount'=>'9007199254740992.01','status'=>'paid'];
$GLOBALS['fixtureDetailPaths']=[];
$selected=publicOrderById($ctx,'42','9999');
publicProductCheck($selected['id']==='9999'&&$selected['amount']==='9007199254740992.01','Selected older order verified exactly without first-page scan');
$expectedPath=str_replace(':id','9999',getenv('DUJIAO_ORDER_DETAIL_PATH')?:'/api/v1/admin/orders/:id');
publicProductCheck($GLOBALS['fixtureDetailPaths']===[[$expectedPath,[],true]],'Exact selected order detail endpoint used');
$valid=$GLOBALS['fixtureOrderDetail'];
foreach ([['id'=>'10000'],['user_id'=>43],['user_id'=>null,'user'=>['id'=>42]],['id'=>true],['order_no'=>[]],['status'=>null],['items'=>[]],['total_amount'=>null]] as $override) {
    $GLOBALS['fixtureOrderDetail']=array_replace($valid,$override);
    publicProductCheck(publicOrderById($ctx,'42','9999')===null,'Different ID/owner must not produce a selected order');
}
$GLOBALS['fixtureOrderDetail']=array_replace($valid,['id'=>'18446744073709551615']);
publicProductCheck(publicOrderById($ctx,'42','18446744073709551615')['id']==='18446744073709551615','Native uint64 detail preserves exact ID');
$GLOBALS['fixtureOrderDetail']=$valid;
$count=count($GLOBALS['fixtureDetailPaths']);
foreach ([true,[9999],1.5,'01','1e3',"9\n",'18446744073709551616'] as $invalid) publicProductCheck(publicOrderById($ctx,'42',$invalid)===null,'Invalid exact ID must not request upstream detail');
publicProductCheck(publicOrderById($ctx,'43','9999')===null&&count($GLOBALS['fixtureDetailPaths'])===$count,'Unverified account or malformed ID cannot make an upstream request');
$GLOBALS['fixtureOrderDetail']=null;
try{publicOrderById($ctx,'42','9999');throw new RuntimeException('Unavailable upstream should not become denied/empty order');}
catch(KoshopPublicIdempotencyException $e){publicProductCheck($e->httpStatus===503,'Unavailable detail preserves retryable 503');}
$GLOBALS['fixtureOrderDetail']=[];
publicProductCheck(publicOrderById($ctx,'42','9999')===null,'HTTP 404 sentinel remains no matching buyer order');
publicProductCheck(strpos($publicSource,'$selectedOrder=publicOrderById($v,$verifiedUserId,$cardIntent[\'id\'])')!==false,'Actual card send must verify the selected detail, not a capped list');
echo "PASS exact selected buyer order detail and owner, missing vs unavailable and native decimal precision.\n";


// Execute the actual explicit buyer product picker with an isolated transport.
$productStart=strpos($publicSource,'function publicProductById(');
$productEnd=strpos($publicSource,'function publicOrders(',$productStart);
publicProductCheck($productStart!==false&&$productEnd>$productStart,'Actual product picker helpers present');
function fixturePublicProductDetail($path,$query,$allow404) {
    $GLOBALS['fixtureProductPaths'][]=[$path,$query,$allow404];
    if(isset($GLOBALS['fixtureAfterProductLookup']))($GLOBALS['fixtureAfterProductLookup'])();
    return $GLOBALS['fixtureProductDetail'];
}
eval(str_replace('publicDujiaoData(','fixturePublicProductDetail(',substr($publicSource,$productStart,$productEnd-$productStart)));
$GLOBALS['fixtureProductPaths']=[];
$active=['id'=>42,'is_active'=>true,'title'=>['zh-CN'=>'Current title'],'price_amount'=>'12.34','slug'=>'new-product','images'=>['/uploads/current.png']];
$GLOBALS['fixtureProductDetail']=$active;
$context=['koshop_last_product_id'=>'42','koshop_last_product_title'=>'Stale','koshop_last_product_price'=>'0.01'];
$preview=publicProductPicker($context);
publicProductCheck($preview['id']==='42'&&$preview['title']==='Current title'&&$preview['price']==='12.34','Picker must display current authoritative metadata rather than stored stale context');
$expected=str_replace(':id','42',getenv('DUJIAO_PRODUCT_DETAIL_PATH')?:'/api/v1/admin/products/:id');
publicProductCheck($GLOBALS['fixtureProductPaths']===[[$expected,[],true]],'Picker queries only selected authoritative product');
foreach([['id'=>43],['is_active'=>false],['price_amount'=>null]] as $override){
    $GLOBALS['fixtureProductDetail']=array_replace($active,$override);
    publicProductCheck(publicProductPicker($context)===null,'Unavailable/invalid product must not be offered as a card');
}
$GLOBALS['fixtureProductDetail']=[];
publicProductCheck(publicProductPicker($context)===null,'Not-found product is not a sendable choice');
$GLOBALS['fixtureProductDetail']=null;
try{publicProductPicker($context);throw new RuntimeException('Upstream failure must not masquerade as no products');}
catch(KoshopPublicIdempotencyException $e){publicProductCheck($e->httpStatus===503,'Explicit picker retains retryable unavailable status');}
publicProductCheck(publicProductById('42')===null,'Optional startup context remains best effort');
$count=count($GLOBALS['fixtureProductPaths']);
foreach([true,[42],'01',1.5,'1e2','18446744073709551616'] as $invalid)publicProductCheck(publicProductPicker(['koshop_last_product_id'=>$invalid])===null,'Malformed ID cannot query upstream');
publicProductCheck(count($GLOBALS['fixtureProductPaths'])===$count,'Malformed product ID made an upstream request');
// Execute the actual route and current session reads around a controlled
// upstream lookup. The earlier isolated picker exercises authoritative data.
class ProductRouteResponse extends RuntimeException {public function __construct(public array $payload,public int $status){parent::__construct('captured product response');}}
class ezcDbInstance {public static PDO $db;public static function get():PDO{return self::$db;}}
function vars($c){$v=json_decode((string)($c->chat_variables??''),true);return is_array($v)?$v:[];}
function enforcePublicLimit(...$args){}
function pout($payload,$status=200){throw new ProductRouteResponse($payload,(int)$status);}
$sessionStart=strpos($publicSource,'function koshopPublicReadSessionRow(');
$sessionEnd=strpos($publicSource,'function readstate(',$sessionStart);
$productRouteStart=strpos($publicSource,"if(\$action==='products'){");
$productRouteEnd=strpos($publicSource,"if(\$action==='orders'){",$productRouteStart);
publicProductCheck($sessionStart!==false&&$sessionEnd>$sessionStart&&$productRouteStart!==false&&$productRouteEnd>$productRouteStart,'Actual product and current session helpers present');
eval(substr($publicSource,$sessionStart,$sessionEnd-$sessionStart));
$productRoute=substr($publicSource,$productRouteStart,$productRouteEnd-$productRouteStart);
function runCurrentProductPicker($route,$hash,$c){
    $action='products';$sessionRateKey='fixture';
    try{eval($route);}
    catch(ProductRouteResponse $r){return ['status'=>$r->status,'payload'=>$r->payload];}
    catch(KoshopPublicIdempotencyException $e){return ['status'=>$e->httpStatus,'payload'=>['ok'=>false]];}
    throw new RuntimeException('Expected product route response');
}
function verifyProductPickerSession(PDO $db,$route,$active){
    ezcDbInstance::$db=$db;$driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $db->exec($driver==='mysql'?'CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY,hash VARCHAR(40),chat_variables TEXT) ENGINE=InnoDB':'CREATE TEMPORARY TABLE lh_chat(id INTEGER PRIMARY KEY,hash TEXT,chat_variables TEXT)');
    $vars=json_encode(['koshop_last_product_id'=>'42']);
    $db->prepare('INSERT INTO lh_chat VALUES(7,?,?)')->execute(['fixture-current',$vars]);
    $c=(object)['id'=>7,'chat_variables'=>json_encode(['koshop_last_product_id'=>'99'])];
    $GLOBALS['fixtureProductDetail']=$active;$GLOBALS['fixtureProductPaths']=[];
    $normal=runCurrentProductPicker($route,'fixture-current',$c);
    publicProductCheck($normal['status']===200&&($normal['payload']['items'][0]['id']??null)==='42'&&count($GLOBALS['fixtureProductPaths'])===1,'Picker must use current authoritative session product, not stale ORM context');
    $before=count($GLOBALS['fixtureProductPaths']);
    $db->prepare('UPDATE lh_chat SET hash=? WHERE id=7')->execute(['rotated']);
    $denied=runCurrentProductPicker($route,'fixture-current',$c);
    publicProductCheck($denied['status']===403&&count($GLOBALS['fixtureProductPaths'])===$before,'Revoked session cannot query product metadata');
    $db->prepare('UPDATE lh_chat SET hash=? WHERE id=7')->execute(['fixture-current']);
    $GLOBALS['fixtureAfterProductLookup']=static function()use($db){$db->prepare('UPDATE lh_chat SET hash=? WHERE id=7')->execute(['rotated']);};
    try{$denied=runCurrentProductPicker($route,'fixture-current',$c);}finally{unset($GLOBALS['fixtureAfterProductLookup']);}
    publicProductCheck($denied['status']===403&&!isset($denied['payload']['items']),'Rotation during lookup cannot disclose prior session product');
    $db->prepare('UPDATE lh_chat SET hash=? WHERE id=7')->execute(['fixture-current']);
    $GLOBALS['fixtureAfterProductLookup']=static function()use($db){$db->prepare('UPDATE lh_chat SET chat_variables=? WHERE id=7')->execute([json_encode(['koshop_last_product_id'=>'43'])]);};
    try{$changed=runCurrentProductPicker($route,'fixture-current',$c);}finally{unset($GLOBALS['fixtureAfterProductLookup']);}
    publicProductCheck($changed['status']===409&&!isset($changed['payload']['items']),'Product context change during lookup must not return old card');
    $db->prepare('UPDATE lh_chat SET chat_variables=? WHERE id=7')->execute(['{}']);
    $before=count($GLOBALS['fixtureProductPaths']);$missing=runCurrentProductPicker($route,'fixture-current',$c);
    publicProductCheck($missing['status']===200&&$missing['payload']['items']===[]&&count($GLOBALS['fixtureProductPaths'])===$before,'No current product is an empty picker without upstream I/O');
    echo 'PASS actual buyer product picker current session and context recheck ('.$driver.").\n";
}
verifyProductPickerSession(new PDO('sqlite::memory:',null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]),$productRoute,$active);
if(getenv('KOSHOP_TEST_BUYER_READ_MYSQL')==='1')verifyProductPickerSession(new PDO('mysql:host=127.0.0.1;port=3306;dbname=koshop_bench;charset=utf8mb4','root','root',[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_EMULATE_PREPARES=>false]),$productRoute,$active);
echo "PASS buyer product picker explicit current active metadata, invalid ID and upstream availability.\n";


// Native outer pagination controls explicit order-picker pages, before owner filtering.
$foreignRows=array_fill(0,30,['id'=>1,'user_id'=>99,'order_no'=>'foreign']);
$last=[['id'=>'18446744073709551615','user_id'=>42,'order_no'=>'fixture-last','items'=>[['title'=>'fixture']],'total_amount'=>'2.00','status'=>'paid']];
$envelope=static function($rows,$page,$total,$size=30){return json_encode(['status_code'=>0,'data'=>$rows,'pagination'=>['page'=>$page,'page_size'=>$size,'total'=>$total]]);};
$firstPage=koshopPublicDujiaoOrderPage(200,$envelope($foreignRows,1,31),1,30);
$lastPage=koshopPublicDujiaoOrderPage(200,$envelope($last,2,31),2,30);
publicProductCheck($firstPage!==null&&$firstPage['nextPage']===2&&count($firstPage['rows'])===30,'Raw full page has another page even if no rows survive owner filtering');
publicProductCheck($lastPage!==null&&$lastPage['nextPage']===null,'Last raw page has exact exhaustion proof');
foreach([
  $envelope(array_slice($foreignRows,0,29),1,31),
  $envelope($foreignRows,2,31),
  $envelope($foreignRows,1,31,100),
  $envelope($foreignRows,1,'broken'),
  '{"status_code":0,"data":[]}',
] as $badPage)publicProductCheck(koshopPublicDujiaoOrderPage(200,$badPage,1,30)===null,'Malformed page must not be presented as valid/complete');
publicProductCheck(koshopPublicDujiaoOrderPage(200,$envelope([],1,0),1,30)===['rows'=>[],'nextPage'=>null],'Verified empty raw page');
$GLOBALS['fixtureDetailPaths']=[];
$GLOBALS['fixtureOrderDetail']=$firstPage;
$picker=publicOrderPickerPage(['koshop_user_id'=>'42'],'42',1);
publicProductCheck($picker===['items'=>[],'nextPage'=>2],'Owner filtering cannot truncate order picker');
$GLOBALS['fixtureOrderDetail']=$lastPage;
$picker=publicOrderPickerPage(['koshop_user_id'=>'42'],'42',2);
publicProductCheck($picker['items'][0]['id']==='18446744073709551615'&&$picker['nextPage']===null,'Later owned order must be reachable with exact ID');
publicProductCheck($GLOBALS['fixtureDetailPaths'][1][1]===['user_id'=>'42','page'=>2,'page_size'=>30],'Explicit picker uses bounded requested page and verified buyer');
publicProductCheck($GLOBALS['fixtureDetailPaths'][1][3]===['page'=>2,'pageSize'=>30],'Native pagination metadata required');
$GLOBALS['fixtureOrderDetail']=null;
try{publicOrderPickerPage(['koshop_user_id'=>'42'],'42',2);throw new RuntimeException('Invalid page treated as success');}
catch(KoshopPublicIdempotencyException $e){publicProductCheck($e->httpStatus===503,'Unavailable page retryable, not success');}
publicProductCheck(strpos($publicSource,'$paged?null:count($orders)')!==false,'Single filtered picker page cannot overwrite bound order count');
echo "PASS buyer order picker raw page boundary, owner filtering, exact later ID and unavailable-page handling.\n";

// Native product identity must never be normalized from a malformed scalar.
foreach ([42.0,' 42',"42\n",true,[],['42']] as $bad) {
    publicProductCheck(koshopBuildVerifiedPublicProductCard('42',array_replace($active,['id'=>$bad]))===null,'Malformed upstream product ID must not alias a valid selected product');
    publicProductCheck(koshopBuildVerifiedPublicProductCard($bad,$active)===null,'Malformed requested product ID must not normalize to selected product');
}
publicProductCheck(koshopBuildVerifiedPublicProductCard('1',array_replace($active,['id'=>true]))===null,'Boolean native product ID cannot alias product one');
$max='18446744073709551615';
$maxProduct=array_replace($active,['id'=>$max]);
publicProductCheck(koshopBuildVerifiedPublicProductCard($max,$maxProduct)['productId']===$max,'Exact uint64 product ID remains valid');
publicProductCheck(koshopBuildVerifiedPublicProductCard('18446744073709551616',array_replace($active,['id'=>'18446744073709551616']))===null,'Overflowing uint64 product ID must be rejected');

// Evaluate the actual optional startup product lookup, before chat creation.
$startProductBegin=strpos($publicSource,"\$product=is_array(\$b['product']");
$startProductEnd=strpos($publicSource,'$c=new erLhcoreClassModelChat()',$startProductBegin);
publicProductCheck($startProductBegin!==false&&$startProductEnd>$startProductBegin,'Actual startup product lookup precedes creation');
$startProduct=substr($publicSource,$startProductBegin,$startProductEnd-$startProductBegin);
$GLOBALS['fixtureProductDetail']=$maxProduct;
$GLOBALS['fixtureProductPaths']=[];
foreach ([true,1.0,' 1','01','1e2',[], '18446744073709551616'] as $invalid) {
    $b=['product'=>['id'=>$invalid]];
    eval($startProduct);
    publicProductCheck($verifiedProduct===null,'Malformed optional startup product must be ignored');
}
publicProductCheck($GLOBALS['fixtureProductPaths']===[],'Malformed startup product must never query upstream');
$b=['product'=>['id'=>$max]];
eval($startProduct);
publicProductCheck($verifiedProduct['productId']===$max&&count($GLOBALS['fixtureProductPaths'])===1,'Canonical startup product resolves exact authoritative ID');
echo "PASS exact startup and authoritative product IDs.\n";
