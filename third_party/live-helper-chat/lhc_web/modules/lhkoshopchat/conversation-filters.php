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

function koshopSortConversationItems($items) {
    $items = array_values((array)$items);
    usort($items, function ($a, $b) {
        $pinOrder = (int)!empty($b['isPinned']) <=> (int)!empty($a['isPinned']);
        if ($pinOrder !== 0) return $pinOrder;

        $timeOrder = (int)($b['lastMessageTime'] ?? 0) <=> (int)($a['lastMessageTime'] ?? 0);
        if ($timeOrder !== 0) return $timeOrder;

        // Several messages can share the same second-level timestamp. Use the
        // monotonic LHC message ID so new activity still moves ahead on polling.
        $messageOrder = (int)($b['lastMessageId'] ?? 0) <=> (int)($a['lastMessageId'] ?? 0);
        if ($messageOrder !== 0) return $messageOrder;

        return (int)($b['id'] ?? 0) <=> (int)($a['id'] ?? 0);
    });
    return $items;
}

/** Limit only the serialized inbox/history preview after search and paging.
 * Full message detail and server-side search still use the original text.
 * This prevents a 500-row expanded window from carrying hundreds of full
 * legacy long messages into the bounded BFF response.
 */
function koshopBoundConversationPreviews($items) {
    foreach ($items as &$item) {
        $text=$item['lastMessage']??null;
        if(!is_string($text)||strlen($text)<=2048)continue;
        $prefix=substr($text,0,2045);
        // A valid UTF-8 code point needs at most four bytes; never repeatedly
        // rescan a corrupted legacy string or split a valid code point.
        for($i=0;$i<4;$i++){
            if(preg_match('//u',$prefix)===1)break;
            $prefix=substr($prefix,0,-1);
        }
        if(preg_match('//u',$prefix)!==1){
            $item['lastMessage']='消息预览不可用';
            $item['lastMessageUnavailable']=true;
        }else{
            $item['lastMessage']=$prefix.'…';
        }
        $item['lastMessageTruncated']=true;
    }
    unset($item);
    return $items;
}
