<?php
header('Content-Type: application/json; charset=utf-8'); header('Cache-Control: no-store'); require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/identity.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/public-origin.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/rate-limit.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/order-card.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/media-upload-reconciliation.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/public-media-upload.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/media-upload-validation.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/public-request-guard.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/public-product-policy.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/public-dujiao-policy.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/public-idempotency.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/unread-cache.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/chat-content-url.php'; require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/message-page-request.php';
$origin=$_SERVER['HTTP_ORIGIN']??''; $allowedOrigin=koshopPublicChatAllowedOrigin($origin); if($allowedOrigin!==null){header('Access-Control-Allow-Origin: '.$allowedOrigin);header('Vary: Origin');} header('Access-Control-Allow-Methods: GET, POST, OPTIONS');header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Koshop-Chat-Session, X-Koshop-Chat-Pending-Protocol, X-Koshop-Expected-Buyer-Id');if(($_SERVER['REQUEST_METHOD']??'')==='OPTIONS'){http_response_code(204);exit;}
require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/json-response.php';
function pout($v,$code=200){$response=koshopEncodeJsonResponse($v,$code);http_response_code($response['status']);echo $response['body'];exit;}
function pbody($maxBytes=16384){
    $raw=file_get_contents('php://input',false,null,0,(int)$maxBytes+1);
    if(!is_string($raw))pout(array('ok'=>false,'message'=>'无法读取请求内容'),400);
    if(strlen($raw)>(int)$maxBytes)pout(array('ok'=>false,'message'=>'请求内容过大'),413);
    // Preserve legacy empty POSTs, but never turn malformed JSON or a JSON
    // list/scalar into an empty guest-chat creation request.
    if(trim($raw)==='')return array();
    $v=json_decode($raw,true,512,JSON_BIGINT_AS_STRING);
    if(json_last_error()!==JSON_ERROR_NONE||!is_array($v)||ltrim($raw)[0]!=='{'){
        pout(array('ok'=>false,'message'=>'请求内容必须为有效的 JSON 对象'),400);
    }
    // Native ID precision must not coerce an unquoted JSON number into
    // an opaque request string when JSON_BIGINT_AS_STRING is enabled.
    if(is_string($v['requestId']??null)&&preg_match('/^[0-9]{19,}$/D',$v['requestId'])===1){
        $original=json_decode($raw,true);
        if(!is_string($original['requestId']??null))pout(array('ok'=>false,'message'=>'发送请求 ID 必须为字符串'),400);
    }
    return $v;
}
function ptext($value,$maxBytes,$fallback=''){if(!is_scalar($value))return $fallback;return koshopSafeUtf8Cut(trim((string)$value),(int)$maxBytes);}
function invalidatePublicBuyerUnreadCache($response){if(!is_array($response)||!empty($response['idempotentReplay']))return;try{koshopInvalidateUnreadTotalCache(ezcDbInstance::get());}catch(Throwable $e){error_log('[koshopchat] Failed to invalidate unread total cache after buyer message: '.$e->getMessage());}}
function purl($value,$allowRelative=true){return koshopChatSafeContentURL($value,$allowRelative);}
function enforcePublicLimit($action,$ipLimit,$ipWindow,$sessionKey='',$sessionLimit=null,$sessionWindow=null){$directory=getenv('KOSHOP_RATE_LIMIT_DIR')?:dirname(__DIR__,2).'/var/koshop_rate_limits';$ip=koshopPublicClientIp();$result=koshopPublicRateLimit($directory,$action,$ip,$ipLimit,$ipWindow,$sessionKey,$sessionLimit,$sessionWindow);if(!$result['allowed']){if((int)$result['status']===429)header('Retry-After: '.max(1,(int)$result['retry_after']));pout(array('ok'=>false,'message'=>$result['message']),$result['status']);}}
function safe($o,$n,$d=''){try{return isset($o->$n)?$o->$n:$d;}catch(Throwable $e){return $d;}}
function bj($t,$f='m-d H:i'){$d=new DateTime('@'.(int)$t);$d->setTimezone(new DateTimeZone('Asia/Shanghai'));return $d->format($f);} function vars($c){$v=json_decode((string)safe($c,'chat_variables',''),true);return is_array($v)?$v:array();} function sender($m){return (int)safe($m,'user_id',0)>0||trim((string)safe($m,'name_support',''))!==''?'seller':'buyer';}
function attachment($raw,$meta=''){$kind=is_string($meta)&&$meta!==''?json_decode($meta,true):null;if(is_array($kind)&&($kind['koshopMessageKind']??null)==='text')return null;$x=json_decode((string)$raw,true);return is_array($x)&&isset($x['koshopType'])?koshopChatSanitizeAttachment($x):null;} function markBuyerRead($c,$visibleMessageId,$sessionHash){
    $lastId=(int)$visibleMessageId;
    if($lastId<=0)return;
    $db=ezcDbInstance::get();
    $chatId=(int)$c->id;
    $driver=$db->getAttribute(PDO::ATTR_DRIVER_NAME);
    // Bind the visible cursor to the same current session credential in
    // both the fresh read and the exact-byte compare-and-set. A rotated
    // token must never advance a different buyer's read state.
    for($attempt=0;$attempt<3;$attempt++){
        $row=koshopPublicReadSessionRow($db,$chatId,$sessionHash);
        $raw=$row['chat_variables'];
        $v=($raw===null||$raw==='')?array():json_decode((string)$raw,true);
        if(!is_array($v))throw new RuntimeException('Buyer read conversation variables are invalid');
        $existing=(int)($v['koshop_buyer_read_message_id']??0);
        if(array_key_exists('koshop_buyer_read_message_id',$v)&&$lastId<=$existing){
            $c->chat_variables=(string)$raw;
            return;
        }
        $v['koshop_buyer_read_at']=time();
        $v['koshop_buyer_read_message_id']=$lastId;
        $encoded=json_encode($v,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        $where=$raw===null?'chat_variables IS NULL':($driver==='mysql'?'BINARY chat_variables = BINARY ?':'chat_variables COLLATE BINARY = ?');
        $hashWhere=$driver==='mysql'?'BINARY hash = BINARY ?':'hash COLLATE BINARY = ?';
        $write=$db->prepare('UPDATE lh_chat SET chat_variables = ? WHERE id = ? AND '.$hashWhere.' AND '.$where);
        $params=$raw===null?array($encoded,$chatId,$sessionHash):array($encoded,$chatId,$sessionHash,$raw);
        if($write===false||$write->execute($params)!==true)throw new KoshopPublicIdempotencyException(503,'已读状态暂不可用，请稍后重试。');
        if($write->rowCount()===1){
            $c->chat_variables=$encoded;
            return;
        }
    }
    throw new RuntimeException('Buyer read cursor changed concurrently; retry');
}
/** Current session lookup at the response/read-cursor boundary. */
function koshopPublicReadSessionRow(PDO $db,$chatId,$sessionHash){
    $read=$db->prepare('SELECT hash, chat_variables FROM lh_chat WHERE id = ? LIMIT 1');
    if($read===false||$read->execute(array((int)$chatId))!==true)throw new KoshopPublicIdempotencyException(503,'会话状态暂不可用，请稍后重试。');
    $row=$read->fetch(PDO::FETCH_ASSOC);
    if($row===false&&$read->errorCode()!==null&&$read->errorCode()!=='00000')throw new KoshopPublicIdempotencyException(503,'会话状态暂不可用，请稍后重试。');
    if(!is_array($row)||!is_string($sessionHash)||$sessionHash===''||!is_string($row['hash']??null)||!hash_equals($row['hash'],$sessionHash))
        throw new KoshopPublicIdempotencyException(403,'会话无效');
    return $row;
}
function koshopPublicRefreshReadSnapshot($c,$sessionHash){
    $row=koshopPublicReadSessionRow(ezcDbInstance::get(),(int)$c->id,$sessionHash);
    $c->chat_variables=(string)($row['chat_variables']??'');
}
function readstate($m,$c){$v=vars($c);$buyer=sender($m)==='buyer';$cursorKey=$buyer?'koshop_seller_read_message_id':'koshop_buyer_read_message_id';if(array_key_exists($cursorKey,$v))return (int)$m->id<=(int)$v[$cursorKey];$at=$buyer?(int)($v['koshop_seller_read_at']??0):(int)($v['koshop_buyer_read_at']??0);return (int)$m->time<=$at;}
function messageItem($m,$c){$v=vars($c);$s=sender($m);$a=attachment($m->msg,$m->meta_msg??'');$bn=trim((string)($v['koshop_buyer_name']??''))?:((string)safe($c,'nick','访客'));$ba=koshopChatSafeContentURL($v['koshop_buyer_avatar']??'');$sn=trim((string)safe($m,'name_support',''))?:'店铺客服';return array('id'=>(int)$m->id,'sender'=>$s,'type'=>$a?$a['koshopType']:'text','content'=>$a?($a['text']??'附件'):(string)$m->msg,'url'=>$a?($a['url']??''):'','thumbnailUrl'=>$a?($a['thumbnailUrl']??(($a['koshopType']??'')==='image'?($a['url']??''):'')):'','fileName'=>$a?($a['fileName']??''):'','mimeType'=>$a?($a['mimeType']??''):'','size'=>$a?(int)($a['size']??0):0,'createdAt'=>bj($m->time),'createdAtText'=>bj($m->time,'Y-m-d H:i:s'),'read'=>readstate($m,$c),'readText'=>readstate($m,$c)?'已读':'未读','senderName'=>$s==='seller'?$sn:$bn,'senderAvatar'=>$s==='seller'?'':$ba,'buyerName'=>$bn,'buyerAvatar'=>$ba,'sellerName'=>$sn,'sellerAvatar'=>'','card'=>$a);}
function setprop($o,$n,$v){try{$o->$n=$v;}catch(Throwable $e){}}

function publicProduct($v){if(empty($v['koshop_last_product_id']))return null;return array('id'=>$v['koshop_last_product_id'],'title'=>$v['koshop_last_product_title']??('商品 #'.$v['koshop_last_product_id']),'price'=>$v['koshop_last_product_price']??'0.00','cover'=>purl($v['koshop_last_product_cover']??''),'url'=>purl($v['koshop_last_product_url']??''));}
function publicDujiaoData($path,$query=array(),$emptyOnNotFound=false,$pageRequest=null){$base=rtrim((string)getenv('DUJIAO_API_BASE'),'/');$token=(string)getenv('DUJIAO_ADMIN_TOKEN');if($base===''||$token==='')return null;$url=$base.$path.($query?'?'.http_build_query($query):'');$response=koshopPublicFetchDujiaoResponse($url,'Bearer '.$token,8,KOSHOP_PUBLIC_ADMIN_RESPONSE_MAX_BYTES);if($emptyOnNotFound&&$response!==null&&$response['status']===404)return array();if($response===null)return null;return $pageRequest!==null?koshopPublicDujiaoOrderPage($response['status'],$response['raw'],$pageRequest['page'],$pageRequest['pageSize']):koshopPublicDujiaoResponseData($response['status'],$response['raw']);}function publicDujiao($path,$query=array()){return koshopPublicDujiaoListData(publicDujiaoData($path,$query));}function publicProductById($productId,$strict=false){
    $id=koshopPublicCanonicalNativeId($productId);
    if($id===null)return null;
    $path=getenv('DUJIAO_PRODUCT_DETAIL_PATH')?:'/api/v1/admin/products/:id';
    $path=str_replace(':id',rawurlencode($id),$path);
    $d=publicDujiaoData($path,array(),$strict);
    if(!is_array($d)){
        if($strict)throw new KoshopPublicIdempotencyException(503,'商品服务暂时不可用，请稍后重试');
        return null;
    }
    if(isset($d['product'])&&is_array($d['product']))$d=$d['product'];
    elseif(isset($d['item'])&&is_array($d['item']))$d=$d['item'];
    return koshopBuildVerifiedPublicProductCard($id,$d);
}
function publicProductPicker($variables){
    $id=koshopPublicCanonicalNativeId($variables['koshop_last_product_id']??null);
    if($id===null)return null;
    $card=publicProductById($id,true);
    if($card===null)return null;
    return array('id'=>$card['productId'],'title'=>$card['title'],'price'=>$card['price'],'cover'=>$card['cover'],'url'=>$card['url']);
}
function publicOrders($v,$verifiedUserId=''){
    $uid=trim((string)$verifiedUserId);
    if($uid===''||koshopPublicOrderUserId($v,array('id'=>$uid))==='')return array();
    $raw=publicDujiao(getenv('DUJIAO_ORDERS_PATH')?:'/api/v1/admin/orders',array('user_id'=>$uid,'page_size'=>100));
    if($raw===null)throw new KoshopPublicIdempotencyException(503,'订单服务暂时不可用，请稍后重试');
    $out=array();foreach($raw as $o){$item=koshopPublicDujiaoOrderSummary($o,$uid);if($item!==null)$out[]=$item;}
    return $out;
}
function publicOrderPickerPage($v,$verifiedUserId,$page){
    $uid=trim((string)$verifiedUserId);
    if($uid===''||koshopPublicOrderUserId($v,array('id'=>$uid))==='')return array('items'=>array(),'nextPage'=>null);
    $size=30;
    $data=publicDujiaoData(getenv('DUJIAO_ORDERS_PATH')?:'/api/v1/admin/orders',array('user_id'=>$uid,'page'=>$page,'page_size'=>$size),false,array('page'=>$page,'pageSize'=>$size));
    if($data===null)throw new KoshopPublicIdempotencyException(503,'订单列表暂时不可用，请稍后重试');
    $items=array();foreach($data['rows'] as $row){$summary=koshopPublicDujiaoOrderSummary($row,$uid);if($summary!==null)$items[]=$summary;}
    return array('items'=>$items,'nextPage'=>$data['nextPage']);
}
function publicOrderById($v,$verifiedUserId,$requestedId){
    $uid=trim((string)$verifiedUserId);
    if($uid===''||koshopPublicOrderUserId($v,array('id'=>$uid))==='')return null;
    $id=koshopPublicCanonicalOrderId($requestedId);
    if($id===null)return null;
    $path=getenv('DUJIAO_ORDER_DETAIL_PATH')?:'/api/v1/admin/orders/:id';
    $raw=publicDujiaoData(str_replace(':id',rawurlencode($id),$path),array(),true);
    if($raw===null)throw new KoshopPublicIdempotencyException(503,'订单服务暂时不可用，请稍后重试');
    $summary=koshopPublicDujiaoOrderSummary($raw,$uid);
    return $summary!==null&&$summary['id']===$id&&trim($summary['orderNo'])!==''&&trim($summary['productTitle'])!==''&&trim($summary['statusText'])!==''&&$summary['amount']!==null?$summary:null;
}
function savePublicCard($c,$id,$payload){$allowed=array('product_card','order_card');if(!in_array($payload['koshopType']??'',$allowed,true))pout(array('ok'=>false,'message'=>'卡片类型无效'),422);$m=new erLhcoreClassModelmsg();$m->chat_id=$id;$m->user_id=0;$m->time=time();$m->msg=json_encode($payload,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);$m->saveThis();koshopPublicPersistBuyerMessageState(ezcDbInstance::get(),$c,$m->id,$m->time);return $m;}

function koshopPublicAction($Params) {
    return koshopPublicResolveAction($Params, $_SERVER['REQUEST_URI'] ?? '');
}
$action=koshopPublicAction($Params);if($action===null)pout(array('ok'=>false,'message'=>'接口不存在'),404);$allowedMethod=koshopPublicAllowedMethod($action);if(($_SERVER['REQUEST_METHOD']??'')!==$allowedMethod){header('Allow: '.$allowedMethod.', OPTIONS');pout(array('ok'=>false,'message'=>'请求方法无效，仅支持 '.$allowedMethod),405);}$protocolStatus=koshopPublicBuyerPendingProtocolStatus($action,$_SERVER,getenv('KOSHOP_BUYER_PENDING_PROTOCOL_REQUIRED'));
if($protocolStatus!==200)pout(array('ok'=>false,'message'=>$protocolStatus===426?'客服页面已升级，请刷新页面后继续发送。':'客服发送协议配置异常，请稍后重试。'),$protocolStatus);
$id=0;$hash=null;
if($action!=='start'){
    $id=koshopPublicCanonicalChatId($_GET['id']??null);
    if($id===null)pout(array('ok'=>false,'message'=>'会话无效'),403);
    $hash=koshopPublicSessionCredential($_GET,$_SERVER);
    if($hash===null)pout(array('ok'=>false,'message'=>'会话无效'),403);
}
try{if($action==='start'){enforcePublicLimit('start',20,300);$b=pbody(16384);$name=ptext($b['name']??'','240')?:'访客';$avatar=purl($b['avatar']??'');$browserId=ptext($b['browserId']??'',128);$identity=koshopVerifyBuyerIdentity();$identityStatus=koshopPublicStartIdentityStatus($_SERVER['HTTP_AUTHORIZATION']??null,$identity);if($identityStatus!==200)pout(array('ok'=>false,'message'=>'无法确认登录身份，请检查登录状态后重试。'),$identityStatus);$verifiedUserId=$identity['id']??'';if(array_key_exists('expectedBuyerId',$b)){$expectedBuyer=koshopPublicCanonicalIdentity($b['expectedBuyerId']);if($expectedBuyer===null||$expectedBuyer===''||$verifiedUserId===''||!hash_equals($verifiedUserId,$expectedBuyer))pout(array('ok'=>false,'code'=>'CHAT_IDENTITY_MISMATCH','message'=>'当前登录身份与客服会话不匹配，请重新登录后重试。'),403);}$product=is_array($b['product']??null)?$b['product']:array();$verifiedProductId=koshopPublicCanonicalNativeId($product['id']??null);$verifiedProduct=$verifiedProductId!==null?publicProductById($verifiedProductId):null;$c=new erLhcoreClassModelChat();$c->nick=koshopPublicNativeNick($name);$c->hash=bin2hex(random_bytes(20));$c->time=time();$c->status=1;$c->user_id=1;$c->dep_id=1;$c->user_status=1;$identity=array('koshop_buyer_name'=>$name,'koshop_buyer_avatar'=>$avatar,'koshop_user_id'=>$verifiedUserId,'koshop_identity_verified'=>$verifiedUserId!==''?1:0,'koshop_source'=>koshopPublicChatSource($b['source']??'storefront'),'koshop_browser_id'=>$browserId,'koshop_last_product_id'=>$verifiedProduct['productId']??'','koshop_last_product_title'=>$verifiedProduct['title']??'','koshop_last_product_price'=>$verifiedProduct['price']??'','koshop_last_product_cover'=>$verifiedProduct['cover']??'','koshop_last_product_url'=>$verifiedProduct['url']??'','koshop_guest_order_ids'=>array());$response=koshopPublicCreateSession(ezcDbInstance::get(),$c,$identity);$response['verifiedBuyerId']=$verifiedUserId;pout($response);}
// Native nonthrowing fetch treats every storage exception as a missing chat.
try{$c=erLhcoreClassModelChat::fetch($id,false,true);}
catch(ezcPersistentObjectNotFoundException $e){$c=false;}
catch(Throwable $e){throw new KoshopPublicIdempotencyException(503,'会话授权暂不可用，请稍后重试。');}
if(!$c||$hash===null||!hash_equals((string)$c->hash,$hash))pout(array('ok'=>false,'message'=>'会话无效'),403);
$sessionRateKey=$id.':'.hash('sha256',$hash);
if($action==='send-status'){
    if(($_SERVER['REQUEST_METHOD']??'GET')!=='GET')pout(array('ok'=>false,'message'=>'发送状态查询仅支持 GET'),405);
    enforcePublicLimit('send_status',120,300,$sessionRateKey,60,300);
    $kind=$_GET['kind']??'';
    $requestId=koshopPublicRequireIdempotencyKey($_GET['requestId']??'');
    $status=koshopPublicIdempotencyStatus(ezcDbInstance::get(),$id,$kind,$requestId,$hash);
    pout(array_merge(array('ok'=>true),$status));
}
if($action==='context'){
    $identityOnly=array_key_exists('identity_only',$_GET);
    if($identityOnly&&$_GET['identity_only']!=='1')pout(array('ok'=>false,'message'=>'身份校验参数无效'),400);
    // The lightweight gate verifies the native account/chat binding, but
    // never waits for order summaries or product metadata.
    enforcePublicLimit($identityOnly?'identity_verify':'order_lookup',60,300,$sessionRateKey,20,300);
    $expectedBuyer=$identityOnly?koshopPublicCanonicalIdentity($_SERVER['HTTP_X_KOSHOP_EXPECTED_BUYER_ID']??null):null;
    if($identityOnly&&($expectedBuyer===null||$expectedBuyer===''))
        pout(array('ok'=>false,'message'=>'身份校验参数无效'),400);
    $identity=koshopVerifyBuyerIdentity();
    if($identityOnly&&$identity===null)pout(array('ok'=>false,'message'=>'请先登录后校验客服会话'),401);
    if($identityOnly&&!hash_equals($expectedBuyer,$identity['id']))
        pout(array('ok'=>false,'code'=>'CHAT_IDENTITY_MISMATCH','message'=>'当前登录身份与客服会话不匹配，请重新登录后重试。'),403);
    $bound=koshopPublicBindOrderIdentity(ezcDbInstance::get(),$c,$hash,$identity);
    if(koshopPublicBoundBuyerMismatch($identity,$bound))pout(array('ok'=>false,'code'=>'CHAT_IDENTITY_MISMATCH','message'=>'当前登录身份与客服会话不匹配，请重新登录后重试。'),403);
    $v=$bound['variables'];$verifiedUserId=$bound['id'];
    if($identityOnly){
        if($verifiedUserId==='')pout(array('ok'=>false,'message'=>'无法确认登录身份'),401);
        pout(array('ok'=>true,'identityVerified'=>true,'buyer'=>array('id'=>$verifiedUserId)));
    }
    $orders=$verifiedUserId!==''?publicOrders($v,$verifiedUserId):array();
    if($verifiedUserId!==''){
        $bound=koshopPublicBindOrderIdentity(ezcDbInstance::get(),$c,$hash,$identity,count($orders));
        if(koshopPublicBoundBuyerMismatch($identity,$bound))pout(array('ok'=>false,'code'=>'CHAT_IDENTITY_MISMATCH','message'=>'当前登录身份与客服会话不匹配，请重新登录后重试。'),403);
        $v=$bound['variables'];$verifiedUserId=$bound['id'];
        if($verifiedUserId==='')$orders=array();
    }
    pout(array('ok'=>true,'buyer'=>array('id'=>$verifiedUserId,'name'=>$v['koshop_buyer_name']??'访客','avatar'=>koshopChatSafeContentURL($v['koshop_buyer_avatar']??'')),'product'=>publicProduct($v),'hasOrders'=>count($orders)>0,'orderCount'=>count($orders)));
}
if($action==='products'){
    enforcePublicLimit('products',120,300,$sessionRateKey,30,300);
    // The entrance ORM object may be stale. Verify the current session and
    // selected native product, without holding a DB lock across upstream I/O.
    koshopPublicRefreshReadSnapshot($c,$hash);
    $productVariables=vars($c);
    $selectedProduct=koshopPublicCanonicalNativeId($productVariables['koshop_last_product_id']??null);
    $item=publicProductPicker($productVariables);
    if($selectedProduct!==null){
        koshopPublicRefreshReadSnapshot($c,$hash);
        $currentProduct=koshopPublicCanonicalNativeId(vars($c)['koshop_last_product_id']??null);
        if($currentProduct!==$selectedProduct)
            throw new KoshopPublicIdempotencyException(409,'当前会话商品已变更，请刷新后重试。');
    }
    pout(array('ok'=>true,'items'=>$item===null?array():array($item)));
}
if($action==='orders'){
    enforcePublicLimit('order_lookup',60,300,$sessionRateKey,20,300);
    $paged=array_key_exists('page',$_GET);
    if($paged){
        $rawPage=$_GET['page'];
        if(!is_string($rawPage)||preg_match('/^[1-9][0-9]{0,4}$/D',$rawPage)!==1||(int)$rawPage>10000)pout(array('ok'=>false,'message'=>'订单页码无效或超出可查询范围'),422);
        $page=(int)$rawPage;
    }
    $identity=koshopVerifyBuyerIdentity();$bound=koshopPublicBindOrderIdentity(ezcDbInstance::get(),$c,$hash,$identity);
    if(koshopPublicBoundBuyerMismatch($identity,$bound))pout(array('ok'=>false,'code'=>'CHAT_IDENTITY_MISMATCH','message'=>'当前登录身份与客服会话不匹配，请重新登录后重试。'),403);
    if($bound['id']==='')pout(array('ok'=>false,'message'=>'登录后才能查看订单'),401);
    if($paged){
        $result=publicOrderPickerPage($bound['variables'],$bound['id'],$page);
        $orders=$result['items'];
    }else $orders=publicOrders($bound['variables'],$bound['id']);
    // Recheck the same authenticated identity and current session after the upstream lookup.
    // A picker page is not a total-count snapshot and must not overwrite the
    // stored order summary with the length of a single filtered page.
    $current=koshopPublicBindOrderIdentity(ezcDbInstance::get(),$c,$hash,$identity,$paged?null:count($orders));
    if(koshopPublicBoundBuyerMismatch($identity,$current))pout(array('ok'=>false,'code'=>'CHAT_IDENTITY_MISMATCH','message'=>'当前登录身份与客服会话不匹配，请重新登录后重试。'),403);
    if($current['id']==='')pout(array('ok'=>false,'message'=>'登录后才能查看订单'),401);
    $response=array('ok'=>true,'items'=>$orders);
    if($paged){$response['page']=$page;$response['nextPage']=$result['nextPage'];}
    pout($response);
}
if($action==='send-card'){
    if(($_SERVER['REQUEST_METHOD']??'')!=='POST')pout(array('ok'=>false,'message'=>'请求方法无效'),405);
    enforcePublicLimit('send_card',120,60,$sessionRateKey,30,60);
    $b=pbody(8192);
    $requestId=koshopPublicRequireIdempotencyKey($b['requestId']??'');
    unset($b['requestId']);
    $cardIntent=koshopPublicCardIntent($b);
    if($cardIntent===null)pout(array('ok'=>false,'message'=>'卡片编号或类型无效'),422);
    $verifiedOrderUserId='';
    if(($b['koshopType']??'')==='order_card'){
        enforcePublicLimit('order_lookup',60,300,$sessionRateKey,20,300);
        $identity=koshopVerifyBuyerIdentity();$bound=koshopPublicBindOrderIdentity(ezcDbInstance::get(),$c,$hash,$identity);
        if(koshopPublicBoundBuyerMismatch($identity,$bound))pout(array('ok'=>false,'code'=>'CHAT_IDENTITY_MISMATCH','message'=>'当前登录身份与客服会话不匹配，请重新登录后重试。'),403);
        $v=$bound['variables'];$verifiedUserId=$bound['id'];
        if($verifiedUserId==='')pout(array('ok'=>false,'message'=>'登录后才能发送订单卡片'),401);
        $replay=koshopPublicReplayCommittedCard(ezcDbInstance::get(),$id,$requestId,$cardIntent,koshopPublicReplyAuthorizer($c,$hash,$verifiedUserId));
        if($replay!==null)pout($replay);
        $selectedOrder=publicOrderById($v,$verifiedUserId,$cardIntent['id']);$normalized=koshopNormalizePublicOrderCard($b,$selectedOrder===null?array():array($selectedOrder));
        if($normalized===null)pout(array('ok'=>false,'message'=>'订单不属于当前买家或订单信息无效'),403);
        $b=$normalized;
        $verifiedOrderUserId=$verifiedUserId;
    }elseif(($b['koshopType']??'')==='product_card'){
        $productId=$cardIntent['id'];
        $replay=koshopPublicReplayCommittedCard(ezcDbInstance::get(),$id,$requestId,$cardIntent,koshopPublicReplyAuthorizer($c,$hash));
        if($replay!==null)pout($replay);
        $verifiedProduct=publicProductById($productId,true);
        if($verifiedProduct===null)pout(array('ok'=>false,'message'=>'商品不存在、已下架或商品信息无效'),404);
        $b=$verifiedProduct;
    }else{
        pout(array('ok'=>false,'message'=>'卡片类型无效'),422);
    }
    $payloadHash=koshopPublicIdempotencyPayloadHash('card',$b);
    $response=koshopPublicIdempotencyExecute(ezcDbInstance::get(),$id,'card',$requestId,$payloadHash,function()use($c,$id,$b){
        $m=savePublicCard($c,$id,$b);
        return array('ok'=>true,'message'=>messageItem($m,$c));
    },koshopPublicReplyAuthorizer($c,$hash,$verifiedOrderUserId),$cardIntent);
    invalidatePublicBuyerUnreadCache($response);
    pout($response);
}
if($action==='upload'){
    enforcePublicLimit('upload',30,3600,$sessionRateKey,10,3600);
    $contentLength=(int)($_SERVER['CONTENT_LENGTH']??0);
    if($contentLength>54*1024*1024)pout(array('ok'=>false,'message'=>'上传请求不能超过 54MB'),413);
    if(($_SERVER['REQUEST_METHOD']??'')!=='POST'||!isset($_FILES['file']))pout(array('ok'=>false,'message'=>'请选择文件'),422);
    $requestId=koshopPublicRequireIdempotencyKey($_POST['requestId']??'');
    $type=$_POST['type']??'file';
    if(!in_array($type,array('image','video'),true))pout(array('ok'=>false,'message'=>'暂不支持该文件类型'),422);
    $validated=koshopValidateMediaUploadPart($_FILES['file'],$type);
    if(!$validated['ok'])pout(array('ok'=>false,'message'=>$validated['message']),$validated['status']);
    $f=$validated['file'];$mime=$validated['mime'];
    $fileHash=hash_file('sha256',$f['tmp_name']);
    if(!is_string($fileHash)||$fileHash==='')throw new Exception('无法校验上传文件内容');

    $dir=getenv('KOSHOP_UPLOAD_DIR')?:dirname(__DIR__,2).'/var/koshop_uploads';
    $storedName=bin2hex(random_bytes(20)).'.'.$validated['extension'];
    $thumbnailFile=null;
    $thumbnailName=null;
    if($type==='video'&&isset($_FILES['thumbnail'])){
        $thumb=koshopValidateMediaUploadPart($_FILES['thumbnail'],'thumbnail');
        // A malformed optional thumbnail never opens an arbitrary path,
        // creates a manifest claim or prevents the valid primary video.
        if($thumb['ok']){
            $tf=$thumb['file'];$thumbnailHash=hash_file('sha256',$tf['tmp_name']);
            if(is_string($thumbnailHash)&&$thumbnailHash!==''){
                $thumbnailFile=$tf;
                $thumbnailName=bin2hex(random_bytes(20)).'.'.$thumb['extension'];
            }
        }
    }

    $db=ezcDbInstance::get();
    try {
        if(!is_dir($dir)&&!@mkdir($dir,0750,true)&&!is_dir($dir))throw new KoshopMediaStorageException('Media upload storage directory is unavailable');
        $uploadId=koshopRegisterMediaUpload($db,$id,'buyer-'.bin2hex(random_bytes(16)),$storedName,$thumbnailName,null,$dir);
    } catch(Throwable $e) {
        $failure=koshopMediaUploadFailure($e,false);
        throw new KoshopPublicIdempotencyException($failure['status'],$failure['message']);
    }

    $filePath=rtrim($dir,'/\\\\').'/'.$storedName;
    $base=rtrim(getenv('KOSHOP_UPLOAD_BASE_URL')?:'https://kefu.cn12.vip/var/koshop_uploads','/');
    $thumbUrl=$type==='image'?$base.'/'.$storedName:'';
    $movedThumbnailName=null;
    try {
        if(!move_uploaded_file($f['tmp_name'],$filePath))throw new KoshopMediaStorageException('Unable to persist uploaded primary media');
        if($thumbnailFile!==null&&$thumbnailName!==null){
            $thumbnailPath=rtrim($dir,'/\\\\').'/'.$thumbnailName;
            if(move_uploaded_file($thumbnailFile['tmp_name'],$thumbnailPath)){
                $thumbUrl=$base.'/'.$thumbnailName;
                $movedThumbnailName=$thumbnailName;
            }else{
                clearstatcache(true,$thumbnailPath);
                if(is_link($thumbnailPath)||file_exists($thumbnailPath))throw new KoshopMediaStorageException('Unable to persist uploaded thumbnail');
            }
        }
        koshopSyncStoredMediaUpload($dir,$storedName,$movedThumbnailName,(int)$f['size'],
            $movedThumbnailName!==null?(int)$thumbnailFile['size']:null);
    } catch(Throwable $e) {
        if(!koshopRecoverFailedMediaUpload($db,$dir,$uploadId))
            error_log('[koshopchat] Buyer media storage recovery deferred for manifest '.$uploadId);
        if($e instanceof KoshopMediaStorageException){
            $failure=koshopMediaUploadFailure($e,false);
            throw new KoshopPublicIdempotencyException($failure['status'],$failure['message']);
        }
        throw $e;
    }
    $payload=array('koshopType'=>$type,'url'=>$base.'/'.$storedName,'thumbnailUrl'=>$thumbUrl,'fileName'=>ptext(basename((string)$f['name']),255),'mimeType'=>$mime,'size'=>(int)$f['size'],'text'=>$type==='image'?'图片':'视频');
    $thumbnailHash=$thumbnailHash??'';
    $payloadHash=koshopPublicIdempotencyPayloadHash('media',array('type'=>$type,'fileHash'=>$fileHash,'thumbnailHash'=>$thumbnailHash?:'','fileName'=>$payload['fileName'],'size'=>(int)$f['size']));
    $now=time();
    try {
        $response=koshopPersistPublicMediaUpload($db,$dir,$uploadId,function() use ($db,$dir,$uploadId,$c,$id,$payload,$now,$requestId,$payloadHash,$hash) {
            $response=koshopPublicIdempotencyExecuteInTransaction($db,$id,'media',$requestId,$payloadHash,function() use ($c,$id,$payload,$now) {
                $message=new erLhcoreClassModelmsg();
                $message->chat_id=$id;
                $message->user_id=0;
                $message->time=$now;
                $message->msg=json_encode($payload,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
                $message->saveThis();
                koshopPublicPersistBuyerMessageState(ezcDbInstance::get(),$c,$message->id,$now);
                return array('ok'=>true,'message'=>messageItem($message,$c));
            },koshopPublicReplyAuthorizer($c,$hash));
            if(!empty($response['idempotentReplay']))throw new KoshopPublicIdempotencyReplay($response);
            return $response;
        });
    } catch(KoshopPublicIdempotencyReplay $replay) {
        pout($replay->response);
    }
    invalidatePublicBuyerUnreadCache($response);
    pout($response);
}
if($action==='send'){
    if(($_SERVER['REQUEST_METHOD']??'')!=='POST')pout(array('ok'=>false,'message'=>'请求方法无效'),405);
    enforcePublicLimit('send',120,60,$sessionRateKey,30,60);
    $payload=pbody(16384);
    $requestId=koshopPublicRequireIdempotencyKey($payload['requestId']??'');
    $rawContent=$payload['content']??null;
    if(!is_string($rawContent))pout(array('ok'=>false,'message'=>'消息内容必须为非空文本'),422);
    if(strlen($rawContent)>12000)pout(array('ok'=>false,'message'=>'消息内容不能超过 12000 字节'),413);
    $content=trim($rawContent);
    if($content==='')pout(array('ok'=>false,'message'=>'消息不能为空'),422);
    $payloadHash=koshopPublicIdempotencyPayloadHash('text',array('content'=>$content));
    $response=koshopPublicIdempotencyExecute(ezcDbInstance::get(),$id,'text',$requestId,$payloadHash,function()use($c,$id,$content){
        $now=time();$m=new erLhcoreClassModelmsg();$m->chat_id=$id;$m->user_id=0;$m->time=$now;$m->msg=$content;$m->meta_msg='{"koshopMessageKind":"text"}';$m->saveThis();
        koshopPublicPersistBuyerMessageState(ezcDbInstance::get(),$c,$m->id,$now);
        return array('ok'=>true,'message'=>messageItem($m,$c));
    },koshopPublicReplyAuthorizer($c,$hash));
    invalidatePublicBuyerUnreadCache($response);
    pout($response);
}
if($action==='messages'){
    enforcePublicLimit('messages',300,60,$sessionRateKey,60,60);
    if(($_SERVER['REQUEST_METHOD']??'GET')!=='GET')pout(array('ok'=>false,'message'=>'消息历史接口仅支持 GET'),405);
    $page=koshopParseMessagePageRequest($_GET);
    if(!$page['ok'])pout(array('ok'=>false,'message'=>$page['message']),400);
    $limit=$page['limit'];$mode=$page['mode'];
    $params=array('filter'=>array('chat_id'=>$id),'limit'=>$limit+1);
    if($mode==='newer'){
        $params['filtergt']=array('id'=>$page['afterId']);
        $params['sort']='id ASC';
    }else{
        if($mode==='older')$params['filterlt']=array('id'=>$page['beforeId']);
        $params['sort']='id DESC';
    }
    $rows=erLhcoreClassModelmsg::getList($params);
    $hasMore=count($rows)>$limit;
    $rows=array_slice($rows,0,$limit);
    if($mode!=='newer')$rows=array_reverse($rows);
    $firstId=$rows?(int)reset($rows)->id:null;
    $lastId=$rows?(int)end($rows)->id:0;
    if($mode!=='older'&&$lastId>0)markBuyerRead($c,$lastId,$hash);
    else koshopPublicRefreshReadSnapshot($c,$hash);
    $items=array();
    foreach($rows as $m)$items[]=messageItem($m,$c);
    pout(array('ok'=>true,'items'=>$items,'pagination'=>array(
        'hasOlder'=>$mode==='newer'?false:$hasMore,
        'hasMore'=>$mode==='newer'?$hasMore:false,
        'nextBeforeId'=>$firstId,
        'nextAfterId'=>$lastId
    )));
}}
catch(Throwable $e){
    // Known business failures already carry safe, controlled HTTP/JSON
    // outcomes. Unexpected provider/storage errors can include private
    // payloads, SQL values or credentials, so never log raw exception text.
    if($e instanceof KoshopPublicIdempotencyException){
        pout(array('ok'=>false,'message'=>$e->getMessage()),$e->httpStatus);
    }
    error_log('[koshopchat] Unexpected public chat API failure');
    pout(array('ok'=>false,'message'=>'客服服务暂时不可用'),500);
}
pout(array('ok'=>false,'message'=>'接口不存在'),404);
