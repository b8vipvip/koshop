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
        return (bool) erLhcoreClassChat::hasAccessToRead($chat);
    } catch (Throwable $e) {
        error_log('Koshop dashboard chat access check failed: ' . $e->getMessage());
        return false;
    }
}
