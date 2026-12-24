<?php
/**
 * Encode an API response before declaring its HTTP status successful.
 * Damaged legacy text, invalid UTF-8 or unsupported values must not produce
 * an empty HTTP 200. Do not repair identifiers or log the payload.
 */
function koshopEncodeJsonResponse($payload,$status=200){
    try {
        $encoded=json_encode($payload,JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        if(is_string($encoded))return array('status'=>(int)$status,'body'=>$encoded);
    } catch (Throwable $e) {
        // The payload may contain private customer details; never log it.
    }
    error_log('[koshopchat] API response serialization failed');
    return array('status'=>503,'body'=>'{"ok":false,"message":"服务暂时无法生成响应，请稍后重试。"}');
}
