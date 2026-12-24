<?php

// Public chat workers must never buffer an unbounded upstream response.
// These bounds cover the profile endpoint and admin metadata pages, not files.
const KOSHOP_PUBLIC_PROFILE_RESPONSE_MAX_BYTES = 262144;
const KOSHOP_PUBLIC_ADMIN_RESPONSE_MAX_BYTES = 8388608;

function koshopPublicAppendUpstreamChunk(&$raw, $chunk, $maxBytes) {
    $length=strlen($chunk);
    if ($length>$maxBytes-strlen($raw)) return 0;
    $raw.=$chunk;
    return $length;
}

/**
 * Returns only a complete HTTP response. A failed transfer (including an
 * exceeded write budget, timeout or truncated body) is unavailable, never
 * a partial success. Do not follow redirects carrying authorization.
 */
function koshopPublicFetchDujiaoResponse($url, $authorization, $timeoutSeconds, $maxBytes) {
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
            CURLOPT_HTTPHEADER=>array('Accept: application/json','Authorization: '.$authorization),
            CURLOPT_WRITEFUNCTION=>static function($handle,$chunk) use (&$raw,$maxBytes) {
                return koshopPublicAppendUpstreamChunk($raw,$chunk,$maxBytes);
            }
        ));
        if (!$configured || curl_exec($ch)!==true) return null;
        $code=(int)curl_getinfo($ch,CURLINFO_RESPONSE_CODE);
        return array('status'=>$code,'raw'=>$raw);
    } catch (Throwable $e) {
        return null;
    } finally {
        curl_close($ch);
    }
}
