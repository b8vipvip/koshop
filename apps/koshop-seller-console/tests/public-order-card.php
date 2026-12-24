<?php
require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/order-card.php';

function orderCardCheck(bool $condition, string $message): void {
    if (!$condition) throw new RuntimeException($message);
}

$longTitle = str_repeat('商品', 400);
$serverOrders = array(
    array('id' => 'order-100', 'orderNo' => 'KS20261215001', 'productTitle' => 'Verified product', 'amount' => '129.90', 'statusText' => '已支付', 'createdAt' => '2026-12-15 09:00:00'),
    array('id' => 'order-long', 'orderNo' => 'KS-LONG', 'productTitle' => $longTitle, 'amount' => '1.00', 'statusText' => '已支付', 'createdAt' => '2026-12-15 09:00:00'),
);
$forged = array(
    'koshopType' => 'order_card',
    'orderId' => 'order-100',
    'orderNo' => 'FORGED-ORDER',
    'productTitle' => 'Free item',
    'amount' => '0.01',
    'statusText' => '已退款',
    'createdAt' => '1900-01-01',
    'text' => 'fake',
);
$card = koshopNormalizePublicOrderCard($forged, $serverOrders);
orderCardCheck($card !== null, 'A valid owner-verified order must produce a card.');
orderCardCheck($card['orderNo'] === 'KS20261215001', 'Order number must come from the verified server record.');
orderCardCheck($card['productTitle'] === 'Verified product', 'Product title must come from the verified server record.');
orderCardCheck($card['amount'] === '129.90' && $card['statusText'] === '已支付', 'Amount and status must come from the verified server record.');
orderCardCheck($card['createdAt'] === '2026-12-15 09:00:00', 'Creation time must come from the verified server record.');
orderCardCheck($card['text'] === '[订单] KS20261215001', 'Card text must be normalized from the verified order number.');
orderCardCheck(koshopNormalizePublicOrderCard(array('orderId' => 'order-999'), $serverOrders) === null, 'A non-owned or missing order must not produce a card.');
orderCardCheck(koshopNormalizePublicOrderCard(array('orderId' => ''), $serverOrders) === null, 'An empty order ID must be rejected.');
$longCard = koshopNormalizePublicOrderCard(array('orderId' => 'order-long'), $serverOrders);
orderCardCheck(strlen($longCard['productTitle']) <= 600 && preg_match('//u', $longCard['productTitle']) === 1, 'Truncated server order titles must remain valid UTF-8.');

echo "PASS public order cards: all displayed order fields come from owner-verified server data.\n";

$amountFixture = $serverOrders[0];
$amountFixture['id']='fixture-money';
$amountFixture['amount']='999999999999999999.99';
$verified=koshopNormalizePublicOrderCard(['orderId'=>'fixture-money'],[$amountFixture]);
orderCardCheck(is_array($verified)&&$verified['amount']==='999999999999999999.99','Order card must preserve exact authoritative decimal');
foreach ([null,'1e309','1.234',''] as $amount) {
    $amountFixture['amount']=$amount;
    orderCardCheck(koshopNormalizePublicOrderCard(['orderId'=>'fixture-money'],[$amountFixture])===null,'Unknown or invalid order amount cannot be sent as a card.');
}
echo "PASS public order card exact and unknown amount policy." . PHP_EOL;
