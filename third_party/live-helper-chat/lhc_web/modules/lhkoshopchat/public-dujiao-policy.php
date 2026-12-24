<?php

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
