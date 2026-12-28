<?php
declare(strict_types=1);

require_once dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-origin.php';

function koshopPublicOriginCheck($condition, $message)
{
    if (!$condition) {
        fwrite(STDERR, $message . PHP_EOL);
        exit(1);
    }
}

putenv('KOSHOP_PUBLIC_STOREFRONT_URL=https://mall.numbot.cn');
putenv('KOSHOP_PUBLIC_CHAT_ALLOWED_ORIGINS=https://admin.mall.numbot.cn,https://sell.mall.numbot.cn');

koshopPublicOriginCheck(koshopPublicStorefrontBaseUrl() === 'https://mall.numbot.cn', 'Configured storefront base URL was not used.');
koshopPublicOriginCheck(koshopPublicChatAllowedOrigin('https://mall.numbot.cn') === 'https://mall.numbot.cn', 'Configured storefront origin was not allowed.');
koshopPublicOriginCheck(koshopPublicChatAllowedOrigin('https://admin.mall.numbot.cn') === 'https://admin.mall.numbot.cn', 'Configured extra origin was not allowed.');
koshopPublicOriginCheck(koshopPublicChatAllowedOrigin('https://sell.mall.numbot.cn') === 'https://sell.mall.numbot.cn', 'Configured seller origin was not allowed.');
koshopPublicOriginCheck(koshopPublicChatAllowedOrigin('https://shop.cn12.vip') === 'https://shop.cn12.vip', 'Legacy storefront origin lost migration compatibility.');
koshopPublicOriginCheck(koshopPublicChatAllowedOrigin('https://mall.numbot.cn.attacker.example') === null, 'Untrusted suffix origin was accepted.');
koshopPublicOriginCheck(koshopPublicChatAllowedOrigin('http://localhost:5173') === 'http://localhost:5173', 'Local development origin was rejected.');
koshopPublicOriginCheck(koshopPublicProductUrl('sku with space') === 'https://mall.numbot.cn/products/sku%20with%20space', 'Product cards did not use the configured storefront URL.');

putenv('KOSHOP_PUBLIC_STOREFRONT_URL=https://mall.numbot.cn/untrusted-path');
koshopPublicOriginCheck(koshopPublicStorefrontBaseUrl() === 'https://shop.cn12.vip', 'A storefront URL containing a path was not rejected.');


$publicModuleSourcePath = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php';
$publicModuleSource = file_get_contents($publicModuleSourcePath);
koshopPublicOriginCheck(is_string($publicModuleSource), 'Unable to read the public chat module source.');
koshopPublicOriginCheck(strpos($publicModuleSource, "require_once __DIR__") === false, 'Compiled public chat module still resolves helper includes from the compiled cache directory.');
koshopPublicOriginCheck(strpos($publicModuleSource, "dirname(__DIR__, 2) . '/modules/lhkoshopchat/identity.php'") !== false, 'Public chat helper includes are not anchored to the LHC application root.');
koshopPublicOriginCheck(strpos($publicModuleSource, "dirname(__DIR__,2).'/var/koshop_rate_limits'") !== false, 'Rate-limit storage fallback is not anchored to the LHC application root.');
koshopPublicOriginCheck(strpos($publicModuleSource, "dirname(__DIR__,2).'/var/koshop_uploads'") !== false, 'Upload storage fallback is not anchored to the LHC application root.');
$apiModuleSourcePath = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/api.php';
$apiModuleSource = file_get_contents($apiModuleSourcePath);
koshopPublicOriginCheck(is_string($apiModuleSource), 'Unable to read the seller chat module source.');
koshopPublicOriginCheck(strpos($apiModuleSource, "require_once __DIR__") === false, 'Compiled seller chat module still resolves helper includes from the compiled cache directory.');
koshopPublicOriginCheck(strpos($apiModuleSource, "dirname(__DIR__, 2) . '/modules/lhkoshopchat/operator-access.php'") !== false, 'Seller chat helper includes are not anchored to the LHC application root.');
$dashboardModuleSourcePath = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/dashboard.php';
$dashboardModuleSource = file_get_contents($dashboardModuleSourcePath);
koshopPublicOriginCheck(is_string($dashboardModuleSource), 'Unable to read the seller dashboard module source.');
koshopPublicOriginCheck(strpos($dashboardModuleSource, "require_once __DIR__") === false, 'Compiled dashboard module still resolves helper includes from the compiled cache directory.');
koshopPublicOriginCheck(strpos($dashboardModuleSource, "dirname(__DIR__, 2) . '/modules/lhkoshopchat/dashboard-access.php'") !== false, 'Dashboard helper include is not anchored to the LHC application root.');




echo "Koshop public chat origin configuration regression: ok\n";
