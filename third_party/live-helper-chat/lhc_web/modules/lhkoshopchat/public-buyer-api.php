<?php
require_once __DIR__ . '/public-upstream-budget.php';
require_once __DIR__ . '/public-dujiao-policy.php';
require_once __DIR__ . '/public-product-policy.php';


function koshopPublicProductSlug($value) {
    if (!is_string($value)) return null;
    $slug=trim($value);
    return preg_match('/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/D',$slug)===1?$slug:null;
}

function koshopPublicOrderNo($value) {
    if (!is_string($value)) return null;
    $orderNo=trim($value);
    return preg_match('/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/D',$orderNo)===1?$orderNo:null;
}

function koshopPublicBuyerAuthorization() {
    $header=koshopPublicBuyerBearer($_SERVER['HTTP_AUTHORIZATION']??null);
    if ($header===null || $header==='') throw new KoshopPublicIdempotencyException(401,'请先登录后查看订单。');
    return $header;
}

function koshopPublicBuyerOrderPageFromResponse($httpCode,$raw,$page,$pageSize) {
    if(in_array((int)$httpCode,array(401,403),true))throw new KoshopPublicIdempotencyException((int)$httpCode,'登录状态已失效，请重新登录。');
    if((int)$httpCode<200||(int)$httpCode>=300)throw new KoshopPublicIdempotencyException(503,'订单列表暂时不可用，请稍后重试。');
    $envelope=json_decode((string)$raw,true,512,JSON_BIGINT_AS_STRING);
    $business=is_array($envelope)?($envelope['status_code']??null):null;
    if(in_array($business,array(401,'401',403,'403'),true))throw new KoshopPublicIdempotencyException((int)$business,'登录状态已失效，请重新登录。');
    if(in_array($business,array(404,'404'),true))throw new KoshopPublicIdempotencyException(503,'订单列表暂时不可用，请稍后重试。');
    $result=koshopPublicDujiaoOrderPage($httpCode,$raw,$page,$pageSize);
    if($result===null)throw new KoshopPublicIdempotencyException(503,'订单列表暂时不可用，请稍后重试。');
    return $result;
}

function koshopPublicBuyerData($path,$query=array(),$allowNotFound=false,$pageRequest=null) {
    $base=rtrim((string)getenv('DUJIAO_API_BASE'),'/');
    if ($base==='') throw new KoshopPublicIdempotencyException(503,'商城服务暂时不可用，请稍后重试。');
    $url=$base.$path.($query?'?'.http_build_query($query):'');
    $response=koshopPublicFetchDujiaoResponse($url,koshopPublicBuyerAuthorization(),8,KOSHOP_PUBLIC_BUYER_RESPONSE_MAX_BYTES,true);
    if ($response===null) throw new KoshopPublicIdempotencyException(503,'订单服务暂时不可用，请稍后重试。');
    if (in_array($response['status'],array(401,403),true)) throw new KoshopPublicIdempotencyException($response['status'],'登录状态已失效，请重新登录。');
    if ($allowNotFound && $response['status']===404) return null;
    if ($pageRequest!==null) {
        return koshopPublicBuyerOrderPageFromResponse($response['status'],$response['raw'],$pageRequest['page'],$pageRequest['pageSize']);
    }
    $data=koshopPublicDujiaoResponseData($response['status'],$response['raw']);
    if ($data!==null) return $data;
    $envelope=json_decode($response['raw'],true,512,JSON_BIGINT_AS_STRING);
    $business=is_array($envelope)?($envelope['status_code']??null):null;
    if (in_array($business,array(401,'401',403,'403'),true)) throw new KoshopPublicIdempotencyException((int)$business,'登录状态已失效，请重新登录。');
    if ($allowNotFound && in_array($business,array(404,'404'),true)) return null;
    throw new KoshopPublicIdempotencyException(503,'订单服务暂时不可用，请稍后重试。');
}

function koshopPublicBuyerProductCardFromResponse($slug,$expectedId,$httpCode,$raw) {
    $slug=koshopPublicProductSlug($slug);
    if($slug===null)return null;
    if((int)$httpCode===404)return null;
    $data=koshopPublicDujiaoResponseData($httpCode,$raw);
    if(!is_array($data)||array_is_list($data))return null;
    $actualSlug=koshopPublicProductSlug($data['slug']??null);
    $actualId=koshopPublicCanonicalNativeId($data['id']??null);
    $expected=koshopPublicCanonicalNativeId($expectedId);
    if($actualSlug===null||!hash_equals($slug,$actualSlug)||$actualId===null||($expected!==null&&!hash_equals($expected,$actualId)))return null;
    // The public-by-slug handler only returns published products.
    $data['is_active']=true;
    return koshopBuildVerifiedPublicProductCard($actualId,$data);
}

function koshopPublicBuyerOrderDetailFromResponse($orderNo,$httpCode,$raw) {
    $orderNo=koshopPublicOrderNo($orderNo);
    if($orderNo===null)return null;
    if(in_array((int)$httpCode,array(401,403),true))throw new KoshopPublicIdempotencyException((int)$httpCode,'登录状态已失效，请重新登录。');
    if((int)$httpCode===404)return null;
    if((int)$httpCode<200||(int)$httpCode>=300)throw new KoshopPublicIdempotencyException(503,'订单服务暂时不可用，请稍后重试。');
    $envelope=json_decode((string)$raw,true,512,JSON_BIGINT_AS_STRING);
    $business=is_array($envelope)?($envelope['status_code']??null):null;
    if(in_array($business,array(401,'401',403,'403'),true))throw new KoshopPublicIdempotencyException((int)$business,'登录状态已失效，请重新登录。');
    if(in_array($business,array(404,'404'),true))return null;
    $data=koshopPublicDujiaoResponseData($httpCode,$raw);
    if(!is_array($data)||array_is_list($data))throw new KoshopPublicIdempotencyException(503,'订单服务暂时不可用，请稍后重试。');
    $actual=koshopPublicOrderNo($data['order_no']??null);
    if($actual===null||!hash_equals($orderNo,$actual))return null;
    return koshopPublicBuyerOrderSummary($data);
}

function koshopPublicProductBySlug($slug,$expectedId=null,$strict=false) {
    $slug=koshopPublicProductSlug($slug);
    if ($slug===null) return null;
    $base=rtrim((string)getenv('DUJIAO_API_BASE'),'/');
    if ($base==='') {
        if ($strict) throw new KoshopPublicIdempotencyException(503,'商品服务暂时不可用，请稍后重试。');
        return null;
    }
    $response=koshopPublicFetchDujiaoResponse($base.'/api/v1/public/products/'.rawurlencode($slug),'',5,KOSHOP_PUBLIC_PRODUCT_RESPONSE_MAX_BYTES);
    if ($response===null) {
        if ($strict) throw new KoshopPublicIdempotencyException(503,'商品服务暂时不可用，请稍后重试。');
        return null;
    }
    $envelope=json_decode((string)$response['raw'],true,512,JSON_BIGINT_AS_STRING);
    $business=is_array($envelope)?($envelope['status_code']??null):null;
    if(in_array($business,array(404,'404'),true))return null;
    $card=koshopPublicBuyerProductCardFromResponse($slug,$expectedId,$response['status'],$response['raw']);
    if($card===null&&$strict&&$response['status']!==404)throw new KoshopPublicIdempotencyException(503,'商品服务暂时不可用，请稍后重试。');
    return $card;
}

function koshopPublicBuyerOrderSummary($order) {
    if (!is_array($order) || array_is_list($order)) return null;
    $orderNo=koshopPublicOrderNo($order['order_no']??null);
    if ($orderNo===null) return null;
    $items=$order['items']??array();
    $first=is_array($items)&&isset($items[0])&&is_array($items[0])?$items[0]:array();
    $title=$first['title']??'';
    $title=koshopPublicProductLocalizedTitle($title);
    $amount=koshopPublicExactMoney($order['total_amount']??null);
    if ($amount===null) return null;
    $status=strtolower(is_string($order['status']??null)?$order['status']:'');
    $labels=array('pending_payment'=>'待付款','paid'=>'已支付','processing'=>'待发货','pending_delivery'=>'待发货','delivered'=>'已发货','completed'=>'已完成','closed'=>'已关闭','refunded'=>'已退款');
    $created=$order['created_at']??'';
    if (!is_string($created)) $created='';
    return array('id'=>$orderNo,'orderNo'=>$orderNo,'productTitle'=>$title,'amount'=>$amount,
        'statusText'=>$labels[$status]??$status,'createdAt'=>$created);
}

function koshopPublicBuyerOrders($variables,$verifiedUserId) {
    $uid=koshopPublicCanonicalIdentity($verifiedUserId);
    if ($uid===null || $uid==='' || koshopPublicOrderUserId($variables,array('id'=>$uid))==='') return array();
    $data=koshopPublicBuyerData('/api/v1/orders',array('page'=>1,'page_size'=>100));
    $rows=koshopPublicDujiaoListData($data);
    if ($rows===null) throw new KoshopPublicIdempotencyException(503,'订单列表暂时不可用，请稍后重试。');
    $out=array(); foreach($rows as $row){$summary=koshopPublicBuyerOrderSummary($row);if($summary!==null)$out[]=$summary;}
    return $out;
}

function koshopPublicBuyerOrderPage($variables,$verifiedUserId,$page) {
    $uid=koshopPublicCanonicalIdentity($verifiedUserId);
    if ($uid===null || $uid==='' || koshopPublicOrderUserId($variables,array('id'=>$uid))==='') return array('items'=>array(),'nextPage'=>null);
    $size=30;
    $data=koshopPublicBuyerData('/api/v1/orders',array('page'=>$page,'page_size'=>$size),false,array('page'=>$page,'pageSize'=>$size));
    $items=array();foreach($data['rows'] as $row){$summary=koshopPublicBuyerOrderSummary($row);if($summary!==null)$items[]=$summary;}
    return array('items'=>$items,'nextPage'=>$data['nextPage']);
}

function koshopPublicBuyerOrderByNo($variables,$verifiedUserId,$requestedOrderNo) {
    $uid=koshopPublicCanonicalIdentity($verifiedUserId);
    $orderNo=koshopPublicOrderNo($requestedOrderNo);
    if ($uid===null || $uid==='' || $orderNo===null || koshopPublicOrderUserId($variables,array('id'=>$uid))==='') return null;
    $base=rtrim((string)getenv('DUJIAO_API_BASE'),'/');
    if($base==='')throw new KoshopPublicIdempotencyException(503,'订单服务暂时不可用，请稍后重试。');
    $response=koshopPublicFetchDujiaoResponse($base.'/api/v1/orders/'.rawurlencode($orderNo),koshopPublicBuyerAuthorization(),8,KOSHOP_PUBLIC_BUYER_RESPONSE_MAX_BYTES,true);
    if($response===null)throw new KoshopPublicIdempotencyException(503,'订单服务暂时不可用，请稍后重试。');
    return koshopPublicBuyerOrderDetailFromResponse($orderNo,$response['status'],$response['raw']);
}
