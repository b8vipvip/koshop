<?php

/** Native Money marshals decimal(20,2) as an exact two-place string. */
function koshopPublicExactMoney($value)
{
    if (is_int($value) || is_float($value)) {
        if (!is_finite((float)$value) || $value < 0 || $value > 1e12) return null;
        $value = json_encode($value);
    }
    if (!is_string($value) || !preg_match('/^(\d{1,18})(?:\.(\d{1,2}))?$/D', trim($value), $match)) return null;
    $whole = ltrim($match[1], '0');
    return ($whole === '' ? '0' : $whole) . '.' . str_pad($match[2] ?? '', 2, '0');
}

