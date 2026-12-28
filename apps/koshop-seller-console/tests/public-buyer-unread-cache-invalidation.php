<?php

$publicPath = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php';
$source = file_get_contents($publicPath);
if (!is_string($source)) throw new RuntimeException('Could not read public buyer chat endpoint');

function buyerUnreadCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException('Buyer unread cache invalidation regression: ' . $message);
}
function buyerUnreadSection(string $source, string $start, string $end): string {
    $from = strpos($source, $start);
    if ($from === false) return '';
    $to = strpos($source, $end, $from + strlen($start));
    return $to === false ? '' : substr($source, $from, $to - $from);
}

buyerUnreadCheck(strpos($source, "require_once dirname(__DIR__, 2) . '/modules/lhkoshopchat/unread-cache.php';") !== false, 'shared unread cache helper is loaded');
buyerUnreadCheck(strpos($source, 'function invalidatePublicBuyerUnreadCache(') !== false, 'buyer invalidation helper exists');

$card = buyerUnreadSection($source, "if(\$action==='send-card')", "if(\$action==='upload')");
$media = buyerUnreadSection($source, "if(\$action==='upload')", "if(\$action==='send')");
$text = buyerUnreadSection($source, "if(\$action==='send')", "if(\$action==='messages')");

buyerUnreadCheck($card !== '' && strpos($card, 'invalidatePublicBuyerUnreadCache($response);') !== false, 'card send invalidates cache');
buyerUnreadCheck($media !== '' && strpos($media, 'invalidatePublicBuyerUnreadCache($response);') !== false, 'media send invalidates cache');
buyerUnreadCheck($text !== '' && strpos($text, 'invalidatePublicBuyerUnreadCache($response);') !== false, 'text send invalidates cache');
buyerUnreadCheck(strpos($source, "if(!is_array(\$response)||!empty(\$response['idempotentReplay']))return;") !== false, 'idempotent replay does not invalidate cache');

echo "PASS buyer unread cache invalidation: text, media, card and replay guard.\n";
