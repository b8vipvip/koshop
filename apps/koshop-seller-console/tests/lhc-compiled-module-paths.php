<?php
declare(strict_types=1);

function koshopLhcPathCheck($condition, $message)
{
    if (!$condition) {
        fwrite(STDERR, $message . PHP_EOL);
        exit(1);
    }
}

$root = dirname(__DIR__, 3);
$moduleDir = $root . '/third_party/live-helper-chat/lhc_web/modules/lhkoshopchat';
foreach (array('api.php', 'dashboard.php', 'public.php') as $controller) {
    $source = file_get_contents($moduleDir . '/' . $controller);
    koshopLhcPathCheck(is_string($source), 'Unable to read module controller ' . $controller);
    $sourceWithoutFallback = str_replace('dirname(__DIR__, 2)', '', $source);
    koshopLhcPathCheck(strpos($sourceWithoutFallback, '__DIR__') === false, $controller . ' still depends on the compiled-template directory outside the CLI fallback.');
    koshopLhcPathCheck(strpos($source, "\$_SERVER['DOCUMENT_ROOT']") !== false, $controller . ' does not resolve the live document root.');
    koshopLhcPathCheck(strpos($source, "\$koshopLhcRoot === ''") !== false && strpos($source, 'getenv(\'KOSHOP_LHC_ROOT\')') !== false && strpos($source, 'dirname(__DIR__, 2)') !== false, $controller . ' does not fall back when DOCUMENT_ROOT is empty.');
    koshopLhcPathCheck(strpos($source, "\$koshopModuleDir . '/") !== false, $controller . ' does not use the runtime module directory.');
    koshopLhcPathCheck(strpos($source, "modules/lhkoshopchat") !== false, $controller . ' does not target the installed module directory.');
}

foreach (array('api.php', 'public.php') as $controller) {
    $source = file_get_contents($moduleDir . '/' . $controller);
    koshopLhcPathCheck(strpos($source, "\$koshopLhcRoot . '/var/koshop_uploads'") !== false, $controller . ' upload storage is not rooted at the live document root.');
}
$public = file_get_contents($moduleDir . '/public.php');
koshopLhcPathCheck(strpos($public, "\$koshopLhcRoot . '/var/koshop_rate_limits'") !== false, 'Public chat rate-limit storage is not rooted at the live document root.');

echo "Koshop compiled module path regression: ok\n";
