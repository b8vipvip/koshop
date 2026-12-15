<?php

function koshopFilterConversationItems($items, $tab = 'reception', $filter = 'online', $keyword = '') {
    $tab = strtolower(trim((string)$tab));
    $filter = strtolower(trim((string)$filter));
    $keyword = trim((string)$keyword);
    $needle = function_exists('mb_strtolower') ? mb_strtolower($keyword, 'UTF-8') : strtolower($keyword);
    $filtered = array();

    foreach ((array)$items as $item) {
        if (!is_array($item)) continue;

        if ($filter === 'closed' && ($item['status'] ?? '') !== 'closed') continue;
        if ($filter === 'online' && empty($item['isOnline'])) continue;
        if ($filter === 'starred' && empty($item['isStarred'])) continue;

        if ($tab === 'important' && empty($item['isStarred'])) continue;
        if ($tab === 'trade' && empty($item['hasOrders'])) continue;
        if ($tab === 'shop' && empty($item['hasProduct'])) continue;
        if ($tab === 'marketing' && ($item['source'] ?? '') !== 'marketing') continue;

        if ($needle !== '') {
            $haystack = implode(' ', array(
                (string)($item['buyerName'] ?? ''),
                (string)($item['lastMessage'] ?? ''),
                (string)($item['buyerEmail'] ?? ''),
                (string)($item['buyerPhone'] ?? ''),
                (string)($item['id'] ?? ''),
            ));
            $haystack = function_exists('mb_strtolower') ? mb_strtolower($haystack, 'UTF-8') : strtolower($haystack);
            if (strpos($haystack, $needle) === false) continue;
        }

        $filtered[] = $item;
    }

    return $filtered;
}
