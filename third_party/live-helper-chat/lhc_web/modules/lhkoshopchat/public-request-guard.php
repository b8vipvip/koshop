<?php

/**
 * Resolve only explicit public-chat actions. The bare public endpoint remains
 * a backwards-compatible alias for "start"; unknown paths never create chats.
 */
function koshopPublicResolveAction($params, $uri) {
    foreach (array('user_parameters', 'user_parameters_unordered') as $key) {
        if (isset($params[$key]['action']) && is_scalar($params[$key]['action'])) {
            $action = trim((string)$params[$key]['action']);
            if ($action !== '') return in_array($action, array('start', 'send', 'messages', 'upload', 'context', 'products', 'orders', 'send-card', 'send-status'), true) ? $action : null;
        }
    }

    $path = parse_url((string)$uri, PHP_URL_PATH);
    if (!is_string($path)) $path = '';

    if (preg_match('#/koshopchat/public/(?:\\(action\\)/)?(start|send|messages|upload|context|products|orders|send-card|send-status)/?$#', $path, $match)) {
        return $match[1];
    }

    if (preg_match('#/koshopchat/public/?$#', $path)) {
        return 'start';
    }

    return null;
}

/** Only methods used by deployed clients are allowed, before any session lookup.
 * Legacy GET context/orders/messages can still bind identity or update read state.
 * HEAD and other unsupported methods must not execute those paths.
 */
function koshopPublicAllowedMethod($action) {
    if (in_array($action, array('start', 'send', 'send-card', 'upload'), true)) return 'POST';
    if (in_array($action, array('messages', 'context', 'products', 'orders', 'send-status'), true)) return 'GET';
    return null;
}
function koshopPublicStartMethodAllowed($method) {
    return koshopPublicAllowedMethod('start') === $method;
}

/** Prefer the request header so new clients do not put session credentials in access URLs. */
function koshopPublicSessionCredential($query, $server) {
    $hasQuery = array_key_exists('hash', $query);
    $hasHeader = array_key_exists('HTTP_X_KOSHOP_CHAT_SESSION', $server);
    $queryValue = $query['hash'] ?? null;
    $headerValue = $server['HTTP_X_KOSHOP_CHAT_SESSION'] ?? null;
    $valid = static function($value) {
        return is_string($value) && strlen($value) > 0 && strlen($value) <= 128
            && preg_match('/[\x00-\x20\x7f,]/', $value) === 0;
    };
    if ($hasHeader) {
        if (!$valid($headerValue)) return null;
        if ($hasQuery && (!$valid($queryValue) || !hash_equals($headerValue, $queryValue))) return null;
        return $headerValue;
    }
    return $hasQuery && $valid($queryValue) ? $queryValue : null;
}


/** Return only a canonical positive chat ID representable by the LHC ORM. */
function koshopPublicCanonicalChatId($value) {
    if (is_int($value)) return $value>0 ? $value : null;
    if (!is_string($value)||preg_match('/^[1-9][0-9]*$/D',$value)!==1) return null;
    $max=(string)PHP_INT_MAX;
    if (strlen($value)>strlen($max)||(strlen($value)===strlen($max)&&strcmp($value,$max)>0)) return null;
    return (int)$value;
}

/** Explicit rollout gate for incompatible old buyer send clients.
 * Read/status/start remain available so prior pending attempts can reconcile.
 * An invalid configured gate fails closed only for physical send admissions.
 */
function koshopPublicBuyerPendingProtocolStatus($action,$server,$required){
    if(!in_array($action,array('send','send-card','upload'),true))return 200;
    if($required===false||$required===null||$required===''||$required==='0')return 200;
    if($required!=='2')return 503;
    return ($server['HTTP_X_KOSHOP_CHAT_PENDING_PROTOCOL']??null)==='2'?200:426;
}
