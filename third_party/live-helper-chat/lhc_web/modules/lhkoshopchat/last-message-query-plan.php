<?php

/**
 * Build one parameterized query for the latest messages of legacy chats whose
 * last_msg_id is missing or points to a deleted row.
 */
function koshopBuildFallbackLastMessageQueryPlan($chatIds) {
    $ids = array_values(array_unique(array_filter(
        array_map('intval', (array)$chatIds),
        function ($id) { return $id > 0; }
    )));
    if (!$ids) return array('sql' => '', 'params' => array());

    $placeholders = implode(',', array_fill(0, count($ids), '?'));
    $sql = 'SELECT m.* FROM lh_msg m '
        . 'INNER JOIN (SELECT chat_id, MAX(id) AS latest_id FROM lh_msg '
        . 'WHERE chat_id IN (' . $placeholders . ') GROUP BY chat_id) latest '
        . 'ON latest.latest_id = m.id';

    return array('sql' => $sql, 'params' => $ids);
}
