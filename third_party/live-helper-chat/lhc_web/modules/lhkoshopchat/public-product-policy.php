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

require_once __DIR__ . '/chat-content-url.php';
function koshopPublicProductSafeURL($value)
{
    return koshopChatSafeContentURL($value);
}

require_once __DIR__ . '/public-money.php';
require_once __DIR__ . '/public-dujiao-policy.php';

/**
 * Build a buyer-visible product card exclusively from an authoritative admin
 * product detail response. Never use browser-supplied title, price or media.
 */
function koshopBuildVerifiedPublicProductCard($requestedProductId, $product)
{
    $requestedProductId = koshopPublicCanonicalNativeId($requestedProductId);
    if ($requestedProductId === null || !is_array($product)) return null;
    $actualId = koshopPublicCanonicalNativeId($product['id'] ?? null);
    if ($actualId === null || $actualId !== $requestedProductId) return null;

    if (!array_key_exists('is_active', $product)
        || !filter_var($product['is_active'], FILTER_VALIDATE_BOOLEAN)) return null;

    $title = koshopPublicProductLocalizedTitle($product['title'] ?? $product['title_json'] ?? '');
    $price = koshopPublicExactMoney(array_key_exists('price_amount',$product) ? $product['price_amount'] : ($product['price'] ?? null));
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
