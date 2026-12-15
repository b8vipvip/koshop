<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/identity.php';

function checkOwnership(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$valid = json_encode(array('status_code' => 0, 'data' => array('id' => 42)));
checkOwnership(koshopPublicIdentityIdFromResponse(200, $valid) === '42', 'A valid authenticated /me response must provide the verified user ID.');
checkOwnership(koshopPublicIdentityIdFromResponse(401, $valid) === null, 'An HTTP 401 response must not establish identity.');
checkOwnership(koshopPublicIdentityIdFromResponse(200, '{invalid') === null, 'Malformed JSON must not establish identity.');
checkOwnership(koshopPublicIdentityIdFromResponse(200, json_encode(array('status_code' => 401, 'data' => array('id' => 42)))) === null, 'A business-level auth error must not establish identity.');
checkOwnership(koshopPublicIdentityIdFromResponse(200, json_encode(array('status_code' => 0, 'data' => array()))) === null, 'A response without a user ID must not establish identity.');

$forged = array('koshop_user_id' => '999', 'koshop_guest_order_ids' => array('order-secret'));
checkOwnership(koshopPublicOrderUserId($forged, null) === '', 'Client-supplied user ID and guest order IDs must never grant access.');
checkOwnership(koshopPublicOrderUserId($forged, array('id' => '42')) === '', 'A token for a different account must not read this chat order set.');
checkOwnership(koshopPublicOrderUserId(array('koshop_user_id' => '42'), array('id' => '42')) === '42', 'The matching verified account may read its own orders.');
checkOwnership(koshopPublicOrderUserId(array(), array('id' => '42')) === '42', 'A verified identity may bind an unbound chat session.');

echo "PASS public chat order ownership: forged IDs denied; only verified matching buyer can access orders.\\n";
