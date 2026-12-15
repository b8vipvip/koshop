<?php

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

        $orderNo = substr(trim((string)($order['orderNo'] ?? '')), 0, 80);
        $title = substr(trim((string)($order['productTitle'] ?? '')), 0, 600);
        $amount = substr(trim((string)($order['amount'] ?? '')), 0, 32);
        $status = substr(trim((string)($order['statusText'] ?? '')), 0, 80);
        $createdAt = substr(trim((string)($order['createdAt'] ?? '')), 0, 80);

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
