<?php

function koshopPublicProductLocalizedTitle($value)
{
    if (is_array($value)) {
        foreach (array('zh-CN', 'zh-cn', 'zh', 'en-US', 'en') as $key) {
            if (isset($value[$key]) && is_scalar($value[$key])) {
                $title = trim((string)$value[$key]);
                if ($title !== '') return $title;
            }
        }
        $first = reset($value);
        return is_scalar($first) ? trim((string)$first) : '';
    }
    return is_scalar($value) ? trim((string)$value) : '';
}

function koshopPublicProductSafeURL($value)
{
    if (!is_scalar($value)) return '';
    $value = trim((string)$value);
    if ($value === '' || strlen($value) > 2048) return '';
    if ($value[0] === '/' && substr($value, 0, 2) !== '//') return $value;
    $parts = parse_url($value);
    if (!is_array($parts) || empty($parts['host'])) return '';
    return in_array(strtolower((string)($parts['scheme'] ?? '')), array('http', 'https'), true) ? $value : '';
}

/** Native Money marshals decimal(20,2) as an exact two-place string. */
function koshopPublicExactProductPrice($value)
{
    if (is_int($value) || is_float($value)) {
        if (!is_finite((float)$value) || $value < 0 || $value > 1e12) return null;
        $value = json_encode($value);
    }
    if (!is_string($value) || !preg_match('/^(\d{1,18})(?:\.(\d{1,2}))?$/D', trim($value), $match)) return null;
    $whole = ltrim($match[1], '0');
    return ($whole === '' ? '0' : $whole) . '.' . str_pad($match[2] ?? '', 2, '0');
}

/**
 * Build a buyer-visible product card exclusively from an authoritative admin
 * product detail response. Never use browser-supplied title, price or media.
 */
function koshopBuildVerifiedPublicProductCard($requestedProductId, $product)
{
    $requestedProductId = trim((string)$requestedProductId);
    if ($requestedProductId === '' || !is_array($product)) return null;
    $actualId = trim((string)($product['id'] ?? ''));
    if ($actualId === '' || $actualId !== $requestedProductId) return null;

    if (!array_key_exists('is_active', $product)
        || !filter_var($product['is_active'], FILTER_VALIDATE_BOOLEAN)) return null;

    $title = koshopPublicProductLocalizedTitle($product['title'] ?? $product['title_json'] ?? '');
    $price = koshopPublicExactProductPrice(array_key_exists('price_amount',$product) ? $product['price_amount'] : ($product['price'] ?? null));
    if ($title === '' || $price === null) return null;

    $images = $product['images'] ?? array();
    $firstImage = is_array($images) ? reset($images) : '';
    if (is_array($firstImage)) $firstImage = $firstImage['url'] ?? $firstImage['path'] ?? '';
    $cover = koshopPublicProductSafeURL($firstImage);
    $slug = trim((string)($product['slug'] ?? ''));
    $url = $slug !== '' ? 'https://shop.cn12.vip/products/' . rawurlencode($slug) : '';

    return array(
        'koshopType' => 'product_card',
        'productId' => $actualId,
        'title' => $title,
        'price' => $price,
        'cover' => $cover,
        'url' => $url,
        'text' => '[商品] ' . $title,
    );
}
