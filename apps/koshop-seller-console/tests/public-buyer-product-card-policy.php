<?php
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-product-policy.php';

function publicProductCheck($condition, $message) {
    if (!$condition) {
        fwrite(STDERR, $message . PHP_EOL);
        exit(1);
    }
}

$valid = array(
    'id' => 42,
    'is_active' => true,
    'title' => array('zh-CN' => '权威商品标题', 'en' => 'Authoritative title'),
    'price_amount' => '12.50',
    'images' => array('/uploads/product.jpg'),
    'slug' => 'verified-product',
);
$card = koshopBuildVerifiedPublicProductCard('42', $valid);
publicProductCheck(is_array($card), 'An active authoritative product should produce a card.');
publicProductCheck($card['title'] === '权威商品标题', 'Card title must come from authoritative localized product data.');
publicProductCheck($card['price'] === '12.50', 'Card price must come from authoritative product data.');
publicProductCheck($card['cover'] === '/uploads/product.jpg', 'Card cover must come from authoritative product images.');
publicProductCheck($card['url'] === 'https://shop.cn12.vip/products/verified-product', 'Card URL must be built from the authoritative product slug.');
publicProductCheck($card['text'] === '[商品] 权威商品标题', 'Card text must be rebuilt from the verified title.');

$inactive = $valid;
$inactive['is_active'] = false;
publicProductCheck(koshopBuildVerifiedPublicProductCard('42', $inactive) === null, 'Unpublished products must not be sent.');
publicProductCheck(koshopBuildVerifiedPublicProductCard('43', $valid) === null, 'Mismatched product IDs must be rejected.');
$missingActive = $valid;
unset($missingActive['is_active']);
publicProductCheck(koshopBuildVerifiedPublicProductCard('42', $missingActive) === null, 'Missing active state must fail closed.');
$badPrice = $valid;
$badPrice['price_amount'] = '-1';
publicProductCheck(koshopBuildVerifiedPublicProductCard('42', $badPrice) === null, 'Negative prices must be rejected.');
$badTitle = $valid;
$badTitle['title'] = array();
publicProductCheck(koshopBuildVerifiedPublicProductCard('42', $badTitle) === null, 'Missing product title must be rejected.');
$unsafeImage = $valid;
$unsafeImage['images'] = array('javascript:alert(1)');
$unsafeCard = koshopBuildVerifiedPublicProductCard('42', $unsafeImage);
publicProductCheck($unsafeCard['cover'] === '', 'Unsafe image URLs must be omitted.');

echo "PASS public buyer product cards are rebuilt from authoritative active product data." . PHP_EOL;
