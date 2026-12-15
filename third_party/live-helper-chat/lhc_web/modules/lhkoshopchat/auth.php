<?php

/**
 * Return an HTTP error for an invalid chat API credential, or null when authorized.
 *
 * A missing server-side secret is a service configuration failure, never an
 * authentication bypass.
 */
function koshopChatApiAuthError($expected, $authorization) {
    if (!is_string($expected) || trim($expected) === '') {
        return array(
            'status' => 503,
            'message' => '客服 API 安全令牌未配置'
        );
    }

    if (!is_string($authorization) || !hash_equals('Bearer ' . $expected, $authorization)) {
        return array(
            'status' => 401,
            'message' => '未授权'
        );
    }

    return null;
}
