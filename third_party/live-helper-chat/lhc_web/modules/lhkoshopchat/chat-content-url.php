<?php
/** Validate content URLs again when projecting persisted messages, including old records. */
function koshopChatSafeContentURL($value, $allowRelative = true) {
    if (!is_string($value) || $value === '' || strlen($value) > 2048
        || preg_match('/[\x00-\x20\x7f]/', $value) !== 0
        || strpos($value, '\\') !== false) return '';
    if ($allowRelative && $value[0] === '/' && substr($value, 0, 2) !== '//') return $value;
    $parts = parse_url($value);
    if (!is_array($parts) || empty($parts['host']) || isset($parts['user']) || isset($parts['pass'])) return '';
    return in_array(strtolower((string)($parts['scheme'] ?? '')), array('http', 'https'), true) ? $value : '';
}
function koshopChatSanitizeAttachment($attachment) {
    foreach (array('url','thumbnailUrl','cover') as $field) {
        if (array_key_exists($field, $attachment)) $attachment[$field] = koshopChatSafeContentURL($attachment[$field]);
    }
    return $attachment;
}
