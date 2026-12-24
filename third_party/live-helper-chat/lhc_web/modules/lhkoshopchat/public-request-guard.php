<?php

/**
 * Resolve only explicit public-chat actions. The bare public endpoint remains
 * a backwards-compatible alias for "start"; unknown paths never create chats.
 */
function koshopPublicResolveAction($params, $uri) {
    $allowed = array('start', 'send', 'messages', 'upload', 'context', 'products', 'orders', 'send-card', 'send-status');
    $parameterAction = null;
    if (!is_array($params) || !is_string($uri)) return null;
    foreach (array('user_parameters', 'user_parameters_unordered') as $key) {
        if (!array_key_exists($key, $params)) continue;
        $container = $params[$key];
        // Framework normally supplies arrays, including empty arrays. A
        // malformed explicit action must never become a bare start request.
        if (!is_array($container)) return null;
        if (!array_key_exists('action', $container)) continue;
        $candidate = $container['action'];
        // LHC runModule always assigns every configured URL parameter,
        // even when the URL has no ordered action. Accept its absence
        // placeholders; the actual URL still controls the route.
        if ($candidate === null || $candidate === false || $candidate === '') continue;
        if (!is_string($candidate) || !in_array($candidate, $allowed, true)) return null;
        if ($parameterAction !== null && $parameterAction !== $candidate) return null;
        $parameterAction = $candidate;
    }

    $path = parse_url($uri, PHP_URL_PATH);
    if ($path === false) return null;
    if (!is_string($path)) $path = '';
    if (preg_match('#/koshopchat/public/(?:\\(action\\)/)?(start|send|messages|upload|context|products|orders|send-card|send-status)/?$#', $path, $match)) {
        return $parameterAction === null || $parameterAction === $match[1] ? $match[1] : null;
    }
    if (preg_match('#/koshopchat/public/?$#', $path)) {
        return $parameterAction ?? 'start';
    }
    // Framework routes rewritten through the front controller may expose
    // only the parsed parameters. But an explicit unknown public URL is
    // never allowed to override its own path with another action.
    if (preg_match('#/koshopchat/public/#', $path)) return null;
    return $parameterAction;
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

/** Native LHC lh_chat.nick is VARCHAR(100) characters. Keep the longer
 * display name in KoShop chat_variables but fit the native field exactly.
 */
function koshopPublicNativeNick($name) {
    if (!is_string($name)||preg_match('/^.{1,100}/us',$name,$match)!==1) return '访客';
    return $match[0];
}
function koshopPublicChatSource($value) {
    return in_array($value,array('marketing','storefront'),true)?$value:'storefront';
}
