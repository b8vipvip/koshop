<?php
require_once __DIR__ . '/identity.php';
require_once __DIR__ . '/public-money.php';

/** Dujiao Admin uses HTTP status and an explicit business response code. */
function koshopPublicDujiaoResponseData($httpCode, $raw) {
    if ((int)$httpCode < 200 || (int)$httpCode >= 300 || !is_string($raw)) return null;
    $payload=json_decode($raw,true,512,JSON_BIGINT_AS_STRING);
    if (!is_array($payload) || !array_key_exists('status_code',$payload)
        || !in_array($payload['status_code'],array(0,'0'),true)
        || !array_key_exists('data',$payload) || !is_array($payload['data'])) return null;
    return $payload['data'];
}

/** A verified empty list is distinct from an unavailable/invalid response. */
function koshopPublicDujiaoListData($data) {
    if (!is_array($data)) return null;
    $items=array_is_list($data)?$data:($data['items']??$data['list']??$data['records']??null);
    if (!is_array($items)||!array_is_list($items)) return null;
    foreach($items as $item) if(!is_array($item)||array_is_list($item))return null;
    return $items;
}

/** Only absent owner fields may fall back to a legacy nested identity. */
function koshopPublicDujiaoOrderOwner($order) {
    if (!is_array($order)) return null;
    if (array_key_exists('user_id',$order)) return $order['user_id'];
    $user=$order['user']??null;
    return is_array($user)&&array_key_exists('id',$user)?$user['id']:null;
}


/** Exact native uint64 order ID; never round via a PHP float. */
function koshopPublicCanonicalNativeId($value) {
    if (!is_string($value)&&!is_int($value)) return null;
    $id=(string)$value;
    if (preg_match('/^[1-9][0-9]*$/D',$id)!==1||strlen($id)>20||
        (strlen($id)===20&&strcmp($id,'18446744073709551615')>0)) return null;
    return $id;
}

function koshopPublicCanonicalOrderId($value) { return koshopPublicCanonicalNativeId($value); }

/** Share the same verified owner and exact money projection for list/detail. */
function koshopPublicDujiaoOrderSummary($o,$uid) {
    if (!is_array($o)||koshopPublicCanonicalIdentity(koshopPublicDujiaoOrderOwner($o))!==$uid) return null;
    $orderId=koshopPublicCanonicalOrderId($o['id']??null);
    if ($orderId===null) return null;
    $item=(array)($o['items'][0]??array());
    $title=$o['product_title']??$item['product_title']??$item['title']??'';
    if(is_array($title))$title=$title['zh-CN']??reset($title);
    $status=array('pending_payment'=>'待付款','paid'=>'已支付','processing'=>'待发货','pending_delivery'=>'待发货','delivered'=>'已发货','completed'=>'已完成','closed'=>'已关闭','refunded'=>'已退款');
    return array('id'=>$orderId,'orderNo'=>is_string($o['order_no']??null)?$o['order_no']:'','productTitle'=>is_string($title)?$title:'',
        'amount'=>koshopPublicExactMoney(array_key_exists('total_amount',$o)?$o['total_amount']:($o['amount']??null)),
        'statusText'=>$status[strtolower(is_string($o['status']??null)?$o['status']:'')]??(is_string($o['status']??null)?$o['status']:''),
        'createdAt'=>is_string($o['created_at']??null)?$o['created_at']:'');
}
