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

function koshopPublicStartMethodAllowed($method) {
    return strtoupper((string)$method) === 'POST';
}
