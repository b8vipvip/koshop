<?php

function koshopConversationFlagUpdate($variables, $action, $payload = array()) {
    $keys = array(
        'star' => 'koshop_starred',
        'pin' => 'koshop_pinned',
    );
    if (!isset($keys[$action])) {
        throw new InvalidArgumentException('Unsupported conversation flag');
    }

    $variables = is_array($variables) ? $variables : array();
    $key = $keys[$action];
    $value = array_key_exists('value', (array)$payload)
        ? filter_var($payload['value'], FILTER_VALIDATE_BOOLEAN)
        : empty($variables[$key]);

    $variables[$key] = $value ? 1 : 0;
    return array('variables' => $variables, 'value' => $value);
}


/** Change only the requested flag against the current stored conversation. */
function koshopPersistConversationFlag(PDO $db, $chatId, $action, $payload = array()) {
    $driver = $db->getAttribute(PDO::ATTR_DRIVER_NAME);
    $read = $db->prepare('SELECT chat_variables FROM lh_chat WHERE id = ? LIMIT 1');
    for ($attempt = 0; $attempt < 3; $attempt++) {
        if ($read === false || $read->execute(array((int)$chatId)) !== true)
            throw new RuntimeException('Conversation flag state read failed');
        $row = $read->fetch(PDO::FETCH_ASSOC);
        if (!is_array($row)) throw new RuntimeException('Conversation not found while updating flag');
        $raw = $row['chat_variables'];
        $variables = ($raw === null || $raw === '') ? array() : json_decode((string)$raw, true);
        if (!is_array($variables)) throw new RuntimeException('Conversation variables are invalid');

        // Recompute toggles on each retry rather than replaying a stale
        // snapshot. An explicit unchanged value needs no database write.
        $result = koshopConversationFlagUpdate($variables, $action, $payload);
        if ($result['variables'] === $variables) return $result;
        $encoded = json_encode($result['variables'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        $where = $raw === null ? 'chat_variables IS NULL' : ($driver === 'mysql' ? 'BINARY chat_variables = BINARY ?' : 'chat_variables COLLATE BINARY = ?');
        $write = $db->prepare('UPDATE lh_chat SET chat_variables = ? WHERE id = ? AND ' . $where);
        $params = $raw === null ? array($encoded, (int)$chatId) : array($encoded, (int)$chatId, $raw);
        if ($write === false || $write->execute($params) !== true)
            throw new RuntimeException('Conversation flag write failed');
        if ($write->rowCount() === 1) return $result;
    }
    throw new RuntimeException('Conversation flag changed concurrently; retry');
}

/** Hold the fresh conversation authorization lock through the flag update. */
function koshopPersistAuthorizedConversationFlag(PDO $db, $chatId, $action, $payload, callable $authorize) {
    if ($db->inTransaction()) throw new RuntimeException('Conversation flag transaction state is invalid');
    try {
        if ($db->beginTransaction() !== true || !$db->inTransaction())
            throw new RuntimeException('Conversation flag transaction did not start');
        $authorize($db);
        $result = koshopPersistConversationFlag($db, $chatId, $action, $payload);
        if ($db->commit() !== true)
            throw new RuntimeException('Conversation flag commit could not be confirmed');
        return $result;
    } catch (Throwable $e) {
        try {
            if ($db->inTransaction() && $db->rollBack() !== true)
                error_log('[koshopchat] Conversation flag rollback could not be confirmed');
        } catch (Throwable $rollbackError) {
            error_log('[koshopchat] Conversation flag rollback failed; original error retained');
        }
        throw $e;
    }
}
