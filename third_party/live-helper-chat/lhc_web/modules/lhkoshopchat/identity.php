<?php
require_once __DIR__ . '/public-upstream-budget.php';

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

    $profile=$data['data']??null;
    if(!is_array($profile)||array_is_list($profile))return null;
    // A present authoritative id cannot be replaced by a nested legacy alias.
    $nested=$profile['user']??null;
    $rawId=array_key_exists('id',$profile)?$profile['id']:(is_array($nested)?($nested['id']??null):null);
    $id=koshopPublicCanonicalIdentity($rawId);
    return $id!==null&&$id!==''?$id:null;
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

    $response=koshopPublicFetchDujiaoResponse($base . '/api/v1/me',trim($authorization),5,KOSHOP_PUBLIC_PROFILE_RESPONSE_MAX_BYTES);
    if ($response===null) return null;
    $id = koshopPublicIdentityIdFromResponse($response['status'], $response['raw']);
    return $id === null ? null : array('id' => $id);
}

/**
 * Only the identity verified against Dujiao may be used for public order access.
 * An empty stored identity may be bound once; a different stored identity is denied.
 */
function koshopPublicCanonicalIdentity($value) {
    if ($value === null || $value === '') return '';
    if (!is_string($value)&&!is_int($value))return null;
    $id=(string)$value;
    if(preg_match('/^[1-9][0-9]*$/D',$id)!==1||strlen($id)>20||
        (strlen($id)===20&&strcmp($id,'18446744073709551615')>0))return null;
    return $id;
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
    if ($read === false) throw new KoshopPublicIdempotencyException(503,'会话身份暂不可用，请稍后重试。');
    for ($attempt = 0; $attempt < 3; $attempt++) {
        if ($read->execute(array((int)$chat->id)) !== true)
            throw new KoshopPublicIdempotencyException(503,'会话身份暂不可用，请稍后重试。');
        $row = $read->fetch(PDO::FETCH_ASSOC);
        if ($row === false && $read->errorCode() !== null && $read->errorCode() !== '00000')
            throw new KoshopPublicIdempotencyException(503,'会话身份暂不可用，请稍后重试。');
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
        if ($write === false || $write->execute($params) !== true)
            throw new KoshopPublicIdempotencyException(503,'会话身份保存暂不可用，请稍后重试。');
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
    $id=koshopPublicCanonicalIdentity(is_array($identity)?($identity['id']??null):null);
    return $id!==null&&$id!==''?200:503;
}
