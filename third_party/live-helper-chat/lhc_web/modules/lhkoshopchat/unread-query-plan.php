<?php

/**
 * Build a parameterized, batched unread-message predicate.
 * New sessions use stable message-ID cursors; older sessions fall back to timestamps.
 */
function koshopBuildUnreadQueryPlan($markers) {
    $clauses = array();
    $params = array();

    foreach ((array)$markers as $marker) {
        $chatId = (int)($marker['chat_id'] ?? 0);
        if ($chatId <= 0) {
            continue;
        }

        if (!empty($marker['has_read_message_id'])) {
            $clauses[] = '(chat_id = ? AND user_id = ? AND id > ?)';
            $params[] = $chatId;
            $params[] = 0;
            $params[] = (int)($marker['read_message_id'] ?? 0);
        } elseif (!empty($marker['has_read_at'])) {
            $clauses[] = '(chat_id = ? AND user_id = ? AND time > ?)';
            $params[] = $chatId;
            $params[] = 0;
            $params[] = (int)($marker['read_at'] ?? 0);
        } elseif ((int)($marker['user_status'] ?? 1) === 0) {
            // A newly queued chat has no seller read marker yet.
            $clauses[] = '(chat_id = ? AND user_id = ? AND time > ?)';
            $params[] = $chatId;
            $params[] = 0;
            $params[] = 0;
        }
    }

    return array(
        'where' => implode(' OR ', $clauses),
        'params' => $params,
    );
}
