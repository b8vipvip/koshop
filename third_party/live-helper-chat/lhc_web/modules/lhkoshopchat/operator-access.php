<?php

/**
 * Resolve an LHC operator supplied only by the trusted seller BFF.
 * The BFF maps the authenticated Dujiao username to this ID server-side.
 */
function koshopOperatorIdFromRequest($value = null) {
    if ($value === null) $value = $_SERVER['HTTP_X_KOSHOP_OPERATOR_ID'] ?? '';
    if (!is_scalar($value)) return 0;
    $value = trim((string)$value);
    if ($value === '' || !preg_match('/^[1-9][0-9]{0,9}$/', $value)) return 0;
    $id = (int)$value;
    return $id > 0 ? $id : 0;
}

/** Load the current, enabled LHC operator and its actual permission flags. */
function koshopLoadOperatorContext($operatorId) {
    static $cache = array();
    $operatorId = (int)$operatorId;
    if ($operatorId <= 0) return null;
    if (array_key_exists($operatorId, $cache)) return $cache[$operatorId];

    try {
        if (!class_exists('erLhcoreClassModelUser') || !class_exists('erLhcoreClassUserDep')) return $cache[$operatorId] = null;
        $user = erLhcoreClassModelUser::fetch($operatorId);
        if (!is_object($user) || (int)($user->id ?? 0) !== $operatorId || (int)($user->disabled ?? 1) !== 0) {
            return $cache[$operatorId] = null;
        }
        if (!method_exists($user, 'hasAccessTo')
            || !method_exists('erLhcoreClassUserDep', 'getUserDepartaments')
            || !method_exists('erLhcoreClassUserDep', 'getUserReadDepartments')) {
            return $cache[$operatorId] = null;
        }
        $cacheVersion = (int)($user->cache_version ?? 0);
        $departments = erLhcoreClassUserDep::getUserDepartaments($operatorId, $cacheVersion);
        $readOnlyDepartments = erLhcoreClassUserDep::getUserReadDepartments($operatorId, $cacheVersion);
        if (!is_array($departments) || !is_array($readOnlyDepartments)) return $cache[$operatorId] = null;
        return $cache[$operatorId] = array(
            'id' => $operatorId,
            'user' => $user,
            'all_departments' => (int)($user->all_departments ?? 0),
            'departments' => array_map('intval', $departments),
            'read_only_departments' => array_map('intval', $readOnlyDepartments),
            'allow_open_closed' => (bool)$user->hasAccessTo('lhchat', 'allowopenclosedchats'),
            'allow_open_remote' => (bool)$user->hasAccessTo('lhchat', 'allowopenremotechat'),
        );
    } catch (Throwable $e) {
        error_log('[koshopchat] Failed to load mapped LHC operator permissions: ' . $e->getMessage());
        return $cache[$operatorId] = null;
    }
}

/**
 * Mirrors Live Helper Chat hasAccessToRead() without relying on a PHP-FPM
 * browser session. All role and department data comes from the mapped LHC user.
 */
function koshopOperatorCanReadChat($chat, $operatorId) {
    $operator = koshopLoadOperatorContext($operatorId);
    if ($operator === null || !is_object($chat)) return false;

    $chatOwner = (int)($chat->user_id ?? 0);
    $departmentId = (int)($chat->dep_id ?? 0);
    $status = (int)($chat->status ?? 0);
    $closedStatus = defined('erLhcoreClassModelChat::STATUS_CLOSED_CHAT')
        ? (int)constant('erLhcoreClassModelChat::STATUS_CLOSED_CHAT') : 2;
    $operatorChatStatus = defined('erLhcoreClassModelChat::STATUS_OPERATORS_CHAT')
        ? (int)constant('erLhcoreClassModelChat::STATUS_OPERATORS_CHAT') : 4;

    if ($operator['all_departments'] === 0 && $departmentId !== 0) {
        if (!$operator['allow_open_closed'] && $status === $closedStatus) return false;
        if ($chatOwner === $operator['id']) return true;
        if (!$operator['departments']) return false;
        if (in_array($departmentId, $operator['departments'], true)) {
            if ($operator['allow_open_remote'] || $status === $operatorChatStatus) return true;
            return $chatOwner === 0 || $chatOwner === $operator['id'];
        }
        return false;
    }

    if ($operator['all_departments'] !== 0 && $chatOwner !== 0
        && $chatOwner !== $operator['id'] && !$operator['allow_open_remote']) {
        return false;
    }
    if (!$operator['allow_open_closed'] && $status === $closedStatus) return false;
    return true;
}

/** LHC write permission: owner, or a department not marked read-only. */
function koshopOperatorCanWriteChat($chat, $operatorId) {
    if (!koshopOperatorCanReadChat($chat, $operatorId)) return false;
    $operator = koshopLoadOperatorContext($operatorId);
    if ($operator === null) return false;
    $chatOwner = (int)($chat->user_id ?? 0);
    if ($chatOwner > 0 && $chatOwner === $operator['id']) return true;
    return !in_array((int)($chat->dep_id ?? 0), $operator['read_only_departments'], true);
}

/** Filter a conversation batch before deriving any response data or counts. */
function koshopFilterChatsForOperator($chats, $operatorId) {
    $visible = array();
    foreach ((array)$chats as $chat) {
        if (koshopOperatorCanReadChat($chat, $operatorId)) $visible[] = $chat;
    }
    return $visible;
}

function koshopOperatorDisplayName($operatorId, $fallback = '店铺客服') {
    $operator = koshopLoadOperatorContext($operatorId);
    if ($operator === null) return $fallback;
    $user = $operator['user'];
    foreach (array('chat_nickname', 'name_official', 'name', 'username') as $field) {
        $value = trim((string)($user->$field ?? ''));
        if ($value !== '') return $value;
    }
    return $fallback;
}
