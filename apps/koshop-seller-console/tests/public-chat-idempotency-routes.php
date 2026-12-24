<?php
function publicIdempotencyRouteCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}
$root = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/';
$public = file_get_contents($root . 'public.php');
$guard = file_get_contents($root . 'public-request-guard.php');
$sendStatusAnchor = <<<'SOURCE'
if($action==='send-status')
SOURCE;
$cardAnchor = <<<'SOURCE'
koshopPublicIdempotencyExecute(ezcDbInstance::get(),$id,'card'
SOURCE;
$textAnchor = <<<'SOURCE'
koshopPublicIdempotencyExecute(ezcDbInstance::get(),$id,'text'
SOURCE;
$mediaAnchor = <<<'SOURCE'
koshopPublicIdempotencyExecuteInTransaction($db,$id,'media'
SOURCE;
publicIdempotencyRouteCheck(strpos($public, "require_once __DIR__ . '/public-idempotency.php';") !== false,
    'Public chat must load the durable idempotency implementation.');
publicIdempotencyRouteCheck(strpos($guard, "'send-status'") !== false,
    'The explicit public action resolver must allow send-status.');
publicIdempotencyRouteCheck(strpos($public, $sendStatusAnchor) !== false
    && strpos($public, 'koshopPublicIdempotencyStatus(ezcDbInstance::get(),$id,$kind,$requestId,$hash)') !== false,
    'Status reconciliation must be scoped to the validated buyer chat session.');
publicIdempotencyRouteCheck(strpos($public, $cardAnchor) !== false,
    'Product and order cards must persist idempotency with their verified server payload.');
publicIdempotencyRouteCheck(strpos($public, $textAnchor) !== false,
    'Buyer text messages must persist idempotency transactionally.');
publicIdempotencyRouteCheck(strpos($public, $mediaAnchor) !== false,
    'Media idempotency must share the upload manifest transaction.');
publicIdempotencyRouteCheck(strpos($public, 'new KoshopPublicIdempotencyReplay($response)') !== false
    && strpos($public, 'catch(KoshopPublicIdempotencyReplay $replay)') !== false,
    'Duplicate media retries must clean the redundant upload and return the original message.');
publicIdempotencyRouteCheck(strpos($public, '$fileHash=hash_file(\'sha256\',$f[\'tmp_name\'])') !== false,
    'Media payload identity must use the uploaded file content hash.');
publicIdempotencyRouteCheck(substr_count($public,'koshopPublicReplyAuthorizer($c,$hash)')===3
    && strpos($public,'koshopPublicReplyAuthorizer($c,$hash,$verifiedOrderUserId)')!==false
    && strpos($public,'koshopPublicReplyAuthorizer($c,$hash,$verifiedUserId)')!==false,
    'Every text, card and media send/replay must authorize the current session under the transaction lock.');
$projectionSource=file_get_contents($root.'public-idempotency.php');
publicIdempotencyRouteCheck(substr_count($public,'koshopPublicPersistBuyerMessageState(ezcDbInstance::get(),$c,')===3
    &&strpos($projectionSource,'$chat->updateThis(array(\'update\'=>$columns))')!==false
    &&strpos($projectionSource,"'last_msg_id'=>(int)".'$messageId')!==false
    &&strpos($projectionSource,'Could not persist or verify buyer message projection')!==false,
    'Every buyer message kind shares the same narrow and verified activity update.');
echo "PASS public text, card, media idempotency routes and send-status reconciliation.\\n";

$productReplay=strpos($public,'koshopPublicReplayCommittedCard(ezcDbInstance::get(),$id,$requestId,$cardIntent,koshopPublicReplyAuthorizer($c,$hash))');
$productLookup=strpos($public,'$verifiedProduct=publicProductById($productId,true);',$productReplay);
$orderReplay=strpos($public,'koshopPublicReplayCommittedCard(ezcDbInstance::get(),$id,$requestId,$cardIntent,koshopPublicReplyAuthorizer($c,$hash,$verifiedUserId))');
$orderLookup=strpos($public,'$selectedOrder=publicOrderById($v,$verifiedUserId,$cardIntent[\'id\']);$normalized=', $orderReplay);
publicIdempotencyRouteCheck($productReplay!==false&&$productLookup!==false&&$productReplay<$productLookup
    &&$orderReplay!==false&&$orderLookup!==false&&$orderReplay<$orderLookup
    &&strpos($public,'koshopPublicReplyAuthorizer($c,$hash,$verifiedOrderUserId),$cardIntent)')!==false,
    'Existing card replay precedes mutable metadata lookup; concurrent commit checks the selected item in the normal transaction.');
