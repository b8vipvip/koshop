<?php
function publicIdempotencyRouteCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
$root = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/';
$public = file_get_contents($root . 'public.php');
$guard = file_get_contents($root . 'public-request-guard.php');
publicIdempotencyRouteCheck(strpos($public, "require_once __DIR__ . '/public-idempotency.php';") !== false,
    'Public chat must load the durable idempotency implementation.');
publicIdempotencyRouteCheck(strpos($guard, "'send-status'") !== false,
    'The explicit public action resolver must allow send-status.');
publicIdempotencyRouteCheck(strpos($public, "if($action==='send-status')") !== false
    && strpos($public, 'koshopPublicIdempotencyStatus(ezcDbInstance::get(),$id,$kind,$requestId)') !== false,
    'Status reconciliation must be scoped to the validated buyer chat session.');
publicIdempotencyRouteCheck(strpos($public, "koshopPublicIdempotencyExecute(ezcDbInstance::get(),$id,'card'") !== false,
    'Product and order cards must persist idempotency with their verified server payload.');
publicIdempotencyRouteCheck(strpos($public, "koshopPublicIdempotencyExecute(ezcDbInstance::get(),$id,'text'") !== false,
    'Buyer text messages must persist idempotency transactionally.');
publicIdempotencyRouteCheck(strpos($public, "koshopPublicIdempotencyExecuteInTransaction($db,$id,'media'") !== false,
    'Media idempotency must share the upload manifest transaction.');
publicIdempotencyRouteCheck(strpos($public, 'new KoshopPublicIdempotencyReplay($response)') !== false
    && strpos($public, 'catch(KoshopPublicIdempotencyReplay $replay)') !== false,
    'Duplicate media retries must clean the redundant upload and return the original message.');
publicIdempotencyRouteCheck(strpos($public, '$fileHash=hash_file(\'sha256\',$f[\'tmp_name\'])') !== false,
    'Media payload identity must use the uploaded file content hash.');
echo "PASS public text, card, media idempotency routes and send-status reconciliation.\\n";
