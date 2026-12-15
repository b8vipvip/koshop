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
