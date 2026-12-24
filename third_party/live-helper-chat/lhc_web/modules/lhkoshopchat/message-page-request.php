<?php
/** Shared buyer/seller message history query: no PHP numeric coercion. */
function koshopMessagePageInteger($value,$allowZero=false) {
    if(is_int($value))return ($allowZero?$value>=0:$value>0)?$value:null;
    if(!is_string($value)||preg_match('/^(0|[1-9][0-9]*)$/D',$value)!==1||(!$allowZero&&$value==='0'))return null;
    $max=(string)PHP_INT_MAX;
    if(strlen($value)>strlen($max)||(strlen($value)===strlen($max)&&strcmp($value,$max)>0))return null;
    return (int)$value;
}
function koshopParseMessagePageRequest(array $query) {
    $error=static fn($message)=>array('ok'=>false,'message'=>$message);
    $limit=array_key_exists('limit',$query)?koshopMessagePageInteger($query['limit'],true):50;
    if($limit===null)return $error('limit 无效');
    $hasBefore=array_key_exists('before_id',$query)&&$query['before_id']!=='';
    $hasAfter=array_key_exists('after_id',$query)&&$query['after_id']!=='';
    if($hasBefore&&$hasAfter)return $error('before_id 与 after_id 不能同时使用');
    $after=$hasAfter?koshopMessagePageInteger($query['after_id'],true):null;
    $before=$hasBefore?koshopMessagePageInteger($query['before_id']):null;
    if($hasAfter&&$after===null)return $error('after_id 无效');
    if($hasBefore&&$before===null)return $error('before_id 无效');
    return array('ok'=>true,'limit'=>min(100,max(1,$limit)),'mode'=>$hasAfter?'newer':($hasBefore?'older':'latest'),
        'afterId'=>$after,'beforeId'=>$before);
}
