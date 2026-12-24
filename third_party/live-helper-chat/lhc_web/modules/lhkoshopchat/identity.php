<?php

/**
 * Extract a verified buyer ID from the authenticated Dujiao /api/v1/me response.
 * Never accept a user ID supplied by the browser as proof of ownership.
 */
function koshopPublicIdentityIdFromResponse($httpCode, $raw) {
    if ((int)$httpCode < 200 || (int)$httpCode >= 300 || !is_string($raw)) {
        return null;
    }

    $data = json_decode($raw, true);
    if (!is_array($data) || !array_key_exists('status_code', $data) || (int)$data['status_code'] !== 0) {
        return null;
    }

    $profile = $data['data'] ?? array();
    $id = is_array($profile) ? ($profile['id'] ?? ($profile['user']['id'] ?? null)) : null;
    if (!is_numeric($id) || (int)$id <= 0) {
        return null;
    }

    return (string)(int)$id;
}

function koshopVerifyBuyerIdentity($authorization = null) {
    if ($authorization === null) {
        $authorization = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    }
    if (!is_string($authorization) || !preg_match('/^Bearer\s+([^\s]+)$/', trim($authorization))) {
        return null;
    }

    $base = rtrim((string)getenv('DUJIAO_API_BASE'), '/');
    if ($base === '' || !function_exists('curl_init')) {
        return null;
    }

    $ch = curl_init($base . '/api/v1/me');
    if ($ch === false) {
        return null;
    }

    curl_setopt_array($ch, array(
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_TIMEOUT => 5,
        CURLOPT_HTTPHEADER => array('Accept: application/json', 'Authorization: ' . trim($authorization)),
    ));
    $raw = curl_exec($ch);
    $httpCode = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);

    $id = koshopPublicIdentityIdFromResponse($httpCode, $raw);
    return $id === null ? null : array('id' => $id);
}

/**
 * Only the identity verified against Dujiao may be used for public order access.
 * An empty stored identity may be bound once; a different stored identity is denied.
 */
function koshopPublicOrderUserId($variables, $identity) {
    $verifiedId = trim((string)($identity['id'] ?? ''));
    if ($verifiedId === '') {
        return '';
    }

    $storedId = trim((string)($variables['koshop_user_id'] ?? ''));
    if ($storedId !== '' && !hash_equals($storedId, $verifiedId)) {
        return '';
    }

    return $verifiedId;
}

/**
 * A guest may start without credentials. If credentials were supplied, never
 * silently create an unbound guest conversation when identity verification
 * fails (including an unavailable identity service).
 */
function koshopPublicStartIdentityStatus($authorization, $identity) {
    if ($authorization === null || (is_string($authorization) && trim($authorization) === '')) return 200;
    if (!is_string($authorization) || !preg_match('/^Bearer\s+([^\s]+)$/', trim($authorization))) return 401;
    $id = is_array($identity) ? ($identity['id'] ?? null) : null;
    return (is_string($id) || is_int($id)) && preg_match('/^[1-9][0-9]*$/D', (string)$id) === 1 ? 200 : 503;
}
