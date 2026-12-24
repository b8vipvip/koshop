<?php
require_once __DIR__ . '/rate-limit.php';
require_once __DIR__ . '/public-money.php';

/**
 * Build an order card exclusively from an order returned by the server-side,
 * buyer-owner-verified order lookup. Browser display fields are never trusted.
 */
function koshopNormalizePublicOrderCard($payload, $orders) {
    $requestedId = trim((string)($payload['orderId'] ?? ''));
    if ($requestedId === '' || strlen($requestedId) > 80) {
        return null;
    }

    foreach ((array)$orders as $order) {
        if (!is_array($order)) {
            continue;
        }
        $orderId = trim((string)($order['id'] ?? ''));
        if ($orderId === '' || !hash_equals($orderId, $requestedId)) {
            continue;
        }

        $orderNo = koshopSafeUtf8Cut(trim((string)($order['orderNo'] ?? '')), 80);
        $title = koshopSafeUtf8Cut(trim((string)($order['productTitle'] ?? '')), 600);
        $amount = koshopPublicExactMoney($order['amount'] ?? null);
        if ($amount === null) return null;
        $status = koshopSafeUtf8Cut(trim((string)($order['statusText'] ?? '')), 80);
        $createdAt = koshopSafeUtf8Cut(trim((string)($order['createdAt'] ?? '')), 80);

        return array(
            'koshopType' => 'order_card',
            'orderId' => $orderId,
            'orderNo' => $orderNo,
            'productTitle' => $title,
            'amount' => $amount,
            'statusText' => $status,
            'createdAt' => $createdAt,
            'text' => '[订单] ' . $orderNo,
        );
    }

    return null;
}
