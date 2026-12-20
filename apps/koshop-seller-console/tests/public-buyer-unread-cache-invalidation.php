<?php

$publicPath = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php';
$source = file_get_contents($publicPath);
if (!is_string($source)) throw new RuntimeException('Could not read public buyer chat endpoint');

$checks = array(
    'load shared unread cache helper' => strpos($source, "require_once __DIR__ . '/unread-cache.php';") !== false,
    'define buyer cache invalidation helper' => strpos($source, 'function invalidatePublicBuyerUnreadCache(') !== false,
    'invalidate after card send' => preg_match("/\$response=koshopPublicIdempotencyExecute\\([^;]*'card'[^;]*\\);\\s*invalidatePublicBuyerUnreadCache\\(\$response\\);/s", $source) === 1,
    'invalidate after media send' => preg_match("/koshopPersistPublicMediaUpload\\([^;]*;[\\s\\S]*?invalidatePublicBuyerUnreadCache\\(\$response\\);\\s*pout\\(\$response\\);/", $source) === 1,
    'invalidate after text send' => preg_match("/\$response=koshopPublicIdempotencyExecute\\([^;]*'text'[^;]*\\);[\\s\\S]*?invalidatePublicBuyerUnreadCache\\(\$response\\);\\s*pout\\(\$response\\);/", $source) === 1,
        'skip cache invalidation for idempotent replays' => strpos($source, "!empty(\$response['idempotentReplay'])") !== false,
);
foreach ($checks as $label => $passed) {
    if (!$passed) throw new RuntimeException('Buyer unread cache invalidation regression: ' . $label);
}
echo "PASS buyer unread cache invalidation: text, media, card and replay guard.\n";
