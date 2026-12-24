<?php

/**
 * Extract a verified buyer ID from the authenticated Dujiao /api/v1/me response.
 * Never accept a user ID supplied by the browser as proof of ownership.
 */
function koshopPublicIdentityIdFromResponse($httpCode, $raw) {
    if ((int)$httpCode < 200 || (int)$httpCode >= 300 || !is_string($raw)) {
        return null;
    }

    $data = json_decode($raw, true, 512, JSON_BIGINT_AS_STRING);
    if (!is_array($data) || !array_key_exists('status_code', $data) || !in_array($data['status_code'], array(0, '0'), true)) {
        return null;
    }

    $profile = $data['data'] ?? array();
    $id = is_array($profile) ? ($profile['id'] ?? ($profile['user']['id'] ?? null)) : null;
    // Preserve the exact positive decimal identifier; numeric casts can turn
    // fractions, exponents or an out-of-range integer into a different buyer.
    if ((!is_string($id) && !is_int($id)) || preg_match('/^[1-9][0-9]*$/D', (string)$id) !== 1) {
        return null;
    }

    return (string)$id;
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
function koshopPublicCanonicalIdentity($value) {
    if ($value === null || $value === '') return '';
    if ((!is_string($value) && !is_int($value)) || preg_match('/^[1-9][0-9]*$/D', (string)$value) !== 1) return null;
    return (string)$value;
}

function koshopPublicOrderUserId($variables, $identity) {
    $verifiedId = koshopPublicCanonicalIdentity($identity['id'] ?? null);
    $storedId = koshopPublicCanonicalIdentity($variables['koshop_user_id'] ?? null);
    if ($verifiedId === null || $verifiedId === '' || $storedId === null
        || ($storedId !== '' && !hash_equals($storedId, $verifiedId))) return '';
    return $verifiedId;
}

/** Inspect both current variables and a legacy KoShop identifier if present. */
function koshopPublicOrderRowIdentity($row) {
    $raw = $row['chat_variables'] ?? null;
    $variables = ($raw === null || $raw === '') ? array() : json_decode((string)$raw, true);
    if (!is_array($variables) || ($raw !== null && $raw !== '' && substr(ltrim((string)$raw), 0, 1) !== '{')) {
        throw new RuntimeException('Conversation variables are invalid');
    }
    $identifier = $row['identifier'] ?? null;
    $legacy = null;
    if (is_string($identifier) && strpos($identifier, 'koshop:') === 0) {
        $decoded = base64_decode(substr($identifier, 7), true);
        $legacy = $decoded === false ? null : json_decode($decoded, true);
        if (!is_array($legacy) || substr(ltrim((string)$decoded), 0, 1) !== '{') {
            return array('allowed'=>false, 'variables'=>$variables, 'legacy'=>null, 'id'=>'');
        }
    }
    $stored = koshopPublicCanonicalIdentity($variables['koshop_user_id'] ?? null);
    $fallback = koshopPublicCanonicalIdentity($legacy['koshop_user_id'] ?? null);
    $allowed = $stored !== null && $fallback !== null
        && ($stored === '' || $fallback === '' || hash_equals($stored, $fallback));
    return array('allowed'=>$allowed, 'variables'=>$variables, 'legacy'=>$legacy,
        'id'=>$allowed ? ($stored !== '' ? $stored : $fallback) : '');
}

/**
 * Bind a verified account once and update only its order summary. Compare
 * exact current row bytes (including session hash and any legacy identifier)
 * so concurrent contexts cannot rebind a chat or overwrite read/flag state.
 */
function koshopPublicBindOrderIdentity(PDO $db, $chat, $sessionHash, $identity, $orderCount = null) {
    $verified = koshopPublicCanonicalIdentity($identity['id'] ?? null);
    $driver = $db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $read = $db->prepare('SELECT * FROM lh_chat WHERE id = ? LIMIT 1');
    for ($attempt = 0; $attempt < 3; $attempt++) {
        $read->execute(array((int)$chat->id));
        $row = $read->fetch(PDO::FETCH_ASSOC);
        if (!is_array($row) || !is_string($sessionHash) || $sessionHash === ''
            || !hash_equals((string)($row['hash'] ?? ''), $sessionHash)) {
            throw new KoshopPublicIdempotencyException(403, '会话无效');
        }
        $state = koshopPublicOrderRowIdentity($row);
        $variables = $state['variables'];
        $chat->chat_variables = (string)($row['chat_variables'] ?? '');
        if (!$state['allowed'] || $verified === null || $verified === ''
            || ($state['id'] !== '' && !hash_equals($state['id'], $verified))
            || ($orderCount !== null && $state['id'] !== $verified)) {
            return array('id'=>'', 'variables'=>$variables);
        }
        $next = $variables;
        $next['koshop_user_id'] = $verified;
        $next['koshop_identity_verified'] = 1;
        if ($orderCount !== null) $next['koshop_order_count'] = max(0, (int)$orderCount);
        $legacy = $state['legacy'];
        $nextLegacy = $legacy;
        if ($legacy !== null) {
            $nextLegacy['koshop_user_id'] = $verified;
            $nextLegacy['koshop_identity_verified'] = 1;
            if ($orderCount !== null && array_key_exists('koshop_order_count', $legacy)) {
                $nextLegacy['koshop_order_count'] = max(0, (int)$orderCount);
            }
        }
        if ($next === $variables && $nextLegacy === $legacy) return array('id'=>$verified, 'variables'=>$variables);
        $encoded = json_encode($next, JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        $sets = array('chat_variables = ?');
        $params = array($encoded);
        $newIdentifier = null;
        if ($nextLegacy !== $legacy) {
            $newIdentifier = 'koshop:' . base64_encode(json_encode($nextLegacy, JSON_UNESCAPED_UNICODE|JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR));
            $sets[] = 'identifier = ?';
            $params[] = $newIdentifier;
        }
        $where = array('id = ?');
        $params[] = (int)$chat->id;
        foreach (array('hash','chat_variables','identifier') as $column) {
            if (!array_key_exists($column, $row)) continue;
            if ($row[$column] === null) $where[] = $column . ' IS NULL';
            else {
                $where[] = $driver === 'mysql' ? 'BINARY ' . $column . ' = BINARY ?' : $column . ' COLLATE BINARY = ?';
                $params[] = $row[$column];
            }
        }
        $write = $db->prepare('UPDATE lh_chat SET ' . implode(', ', $sets) . ' WHERE ' . implode(' AND ', $where));
        $write->execute($params);
        if ($write->rowCount() === 1) {
            $chat->chat_variables = $encoded;
            if ($newIdentifier !== null) $chat->identifier = $newIdentifier;
            return array('id'=>$verified, 'variables'=>$next);
        }
    }
    throw new RuntimeException('Conversation identity changed concurrently; retry');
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
