<?php
/**
 * Runtime-configurable buyer storefront URL and CORS allowlist for Koshop chat.
 * Keep legacy storefront origins during migration; deployments can add the
 * active storefront without editing PHP source for each domain change.
 */
function koshopPublicNormalizeHttpsOrigin($value)
{
    $value = trim((string)$value);
    if ($value === '') return null;
    $parts = parse_url($value);
    if (!is_array($parts) || strtolower((string)($parts['scheme'] ?? '')) !== 'https') return null;
    if (empty($parts['host']) || isset($parts['user']) || isset($parts['pass']) || isset($parts['query']) || isset($parts['fragment'])) return null;
    $path = (string)($parts['path'] ?? '');
    if ($path !== '' && $path !== '/') return null;
    $host = strtolower((string)$parts['host']);
    if (!preg_match('/^[a-z0-9.-]+$/', $host)) return null;
    $port = isset($parts['port']) ? ':' . (int)$parts['port'] : '';
    return 'https://' . $host . $port;
}

function koshopPublicStorefrontBaseUrl()
{
    $configured = koshopPublicNormalizeHttpsOrigin(getenv('KOSHOP_PUBLIC_STOREFRONT_URL') ?: '');
    return $configured !== null ? $configured : 'https://shop.cn12.vip';
}

function koshopPublicChatAllowedOrigins()
{
    $origins = array(
        'https://shop.cn12.vip',
        'https://www.shop.cn12.vip',
        koshopPublicStorefrontBaseUrl(),
    );
    $configured = (string)(getenv('KOSHOP_PUBLIC_CHAT_ALLOWED_ORIGINS') ?: '');
    foreach (explode(',', $configured) as $candidate) {
        $origin = koshopPublicNormalizeHttpsOrigin($candidate);
        if ($origin !== null) $origins[] = $origin;
    }
    return array_values(array_unique($origins));
}

/** Return the canonical allowed origin, or null when the browser origin is rejected. */
function koshopPublicChatAllowedOrigin($origin)
{
    $origin = trim((string)$origin);
    if ($origin === '') return null;
    if (preg_match('#^https?://localhost(?::[0-9]{1,5})?$#D', $origin)) return $origin;
    $normalized = koshopPublicNormalizeHttpsOrigin($origin);
    if ($normalized !== null && in_array($normalized, koshopPublicChatAllowedOrigins(), true)) return $normalized;
    return null;
}

function koshopPublicProductUrl($slug)
{
    $slug = trim((string)$slug);
    return $slug === '' ? '' : koshopPublicStorefrontBaseUrl() . '/products/' . rawurlencode($slug);
}
