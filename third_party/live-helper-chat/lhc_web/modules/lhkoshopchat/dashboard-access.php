<?php

/**
 * Dashboard access checks must fail closed. A version mismatch or missing
 * permission API must never make a private conversation visible by default.
 */
function koshopCanReadDashboardChat($chat) {
    if (!class_exists('erLhcoreClassChat') || !method_exists('erLhcoreClassChat', 'hasAccessToRead')) {
        return false;
    }

    try {
        // Native hasAccessToRead returns true/false; a malformed truthy
        // value must never become an authorization decision.
        return erLhcoreClassChat::hasAccessToRead($chat) === true;
    } catch (Throwable $e) {
        error_log('[koshopchat] dashboard chat access check failed');
        return false;
    }
}
