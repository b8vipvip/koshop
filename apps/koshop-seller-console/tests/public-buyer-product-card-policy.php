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
publicProductCheck($card['url'] === 'https://mall.numbot.cn/products/verified-product', 'Card URL must be built from the authoritative product slug on the active storefront.');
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

foreach ([['999999999999999999.99','999999999999999999.99'],['90071992547409.91','90071992547409.91'],['00012.5','12.50'],[12.5,'12.50'],[0,'0.00']] as [$amount,$expected]) {
    $fixture=$valid; $fixture['price_amount']=$amount;
    $actual=koshopBuildVerifiedPublicProductCard('42',$fixture);
    publicProductCheck(is_array($actual)&&$actual['price']===$expected,'Native decimal price must retain exact cents: '.$expected);
}
foreach (['1e309','1e2','3.141','1000000000000000000.00','-0.01',true,NAN,INF,1e13,1.234] as $amount) {
    $fixture=$valid; $fixture['price_amount']=$amount;
    publicProductCheck(koshopBuildVerifiedPublicProductCard('42',$fixture)===null,'Ambiguous or invalid money must fail closed.');
}
$fixture=$valid; $fixture['price_amount']=null; $fixture['price']='1.00';
publicProductCheck(koshopBuildVerifiedPublicProductCard('42',$fixture)===null,'An explicitly invalid native price cannot fall back to another field.');

foreach (['/\\external.invalid/image','https://user:pass@external.invalid/image',"https://external.invalid/\nimage",'//external.invalid/image'] as $url) {
    $fixture=$valid; $fixture['images']=[$url];
    publicProductCheck(koshopBuildVerifiedPublicProductCard('42',$fixture)['cover']==='','Malformed native image URL must be inert.');
}
$fixture=$valid;$fixture['images']=['https://cdn.invalid/product%20cover.png'];
publicProductCheck(koshopBuildVerifiedPublicProductCard('42',$fixture)['cover']==='https://cdn.invalid/product%20cover.png','Native HTTP image URLs remain supported.');

$active=array('id'=>42,'is_active'=>true,'title'=>array('zh-CN'=>'Current title'),'price_amount'=>'12.34','slug'=>'new-product','images'=>array('/uploads/current.png'));
foreach ([42.0,' 42',"42\n",true,[],['42']] as $bad) {
    publicProductCheck(koshopBuildVerifiedPublicProductCard('42',array_replace($active,array('id'=>$bad)))===null,'Malformed upstream product ID must not alias a valid selected product');
    publicProductCheck(koshopBuildVerifiedPublicProductCard($bad,$active)===null,'Malformed requested product ID must not normalize to selected product');
}
publicProductCheck(koshopBuildVerifiedPublicProductCard('1',array_replace($active,array('id'=>true)))===null,'Boolean native product ID cannot alias product one');
$max='18446744073709551615';
$maxProduct=array_replace($active,array('id'=>$max));
$maxCard=koshopBuildVerifiedPublicProductCard($max,$maxProduct);
publicProductCheck(is_array($maxCard)&&$maxCard['productId']===$max,'Exact uint64 product ID remains valid');
publicProductCheck(koshopBuildVerifiedPublicProductCard('18446744073709551616',array_replace($active,array('id'=>'18446744073709551616')))===null,'Overflowing uint64 product ID must be rejected');

echo "PASS public product card fields, exact decimal money, safe images and native product identity." . PHP_EOL;
