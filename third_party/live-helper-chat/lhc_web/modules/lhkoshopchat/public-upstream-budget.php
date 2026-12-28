<?php

// Public chat workers must never buffer an unbounded upstream response.
// These bounds cover the profile endpoint and admin metadata pages, not files.
const KOSHOP_PUBLIC_PROFILE_RESPONSE_MAX_BYTES = 262144;
const KOSHOP_PUBLIC_ADMIN_RESPONSE_MAX_BYTES = 8388608;
const KOSHOP_PUBLIC_BUYER_RESPONSE_MAX_BYTES = 2097152;
const KOSHOP_PUBLIC_PRODUCT_RESPONSE_MAX_BYTES = 1048576;

function koshopPublicAppendUpstreamChunk(&$raw, $chunk, $maxBytes) {
    $length=strlen($chunk);
    if ($length>$maxBytes-strlen($raw)) return 0;
    $raw.=$chunk;
    return $length;
}

/**
 * Returns a complete HTTP response by default. A failed transfer (including an
 * exceeded write budget, timeout or truncated body) is unavailable, never
 * a partial success. The identity verifier can retain definitive denial
 * status alone, never body bytes. Do not follow redirects carrying authorization.
 */
function koshopPublicFetchDujiaoResponse($url, $authorization, $timeoutSeconds, $maxBytes, $preserveIdentityDenial=false) {
    if (!function_exists('curl_init')) return null;
    $ch=curl_init($url);
    if ($ch===false) return null;
    $raw='';
    try {
        $configured=curl_setopt_array($ch,array(
            CURLOPT_RETURNTRANSFER=>false,
            CURLOPT_FOLLOWLOCATION=>false,
            CURLOPT_CONNECTTIMEOUT=>3,
            CURLOPT_TIMEOUT=>$timeoutSeconds,
            CURLOPT_HTTPHEADER=>array_values(array_filter(array('Accept: application/json',$authorization!==''?'Authorization: '.$authorization:null))),
            CURLOPT_WRITEFUNCTION=>static function($handle,$chunk) use (&$raw,$maxBytes) {
                return koshopPublicAppendUpstreamChunk($raw,$chunk,$maxBytes);
            }
        ));
        if (!$configured) return null;
        $complete=curl_exec($ch)===true;
        $code=(int)curl_getinfo($ch,CURLINFO_RESPONSE_CODE);
        if (!$complete) {
            // Only the identity verifier opts in: a final HTTP authorization
            // denial is definitive even if its body was truncated or timed
            // out. Never expose partial bytes or infer a successful identity.
            if ($preserveIdentityDenial&&in_array($code,array(401,403),true))
                return array('status'=>$code,'raw'=>'');
            return null;
        }
        return array('status'=>$code,'raw'=>$raw);
    } catch (Throwable $e) {
        return null;
    } finally {
        curl_close($ch);
    }
}
