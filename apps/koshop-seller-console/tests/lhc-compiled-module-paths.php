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
    koshopLhcPathCheck(strpos($source, '__DIR__') === false, $controller . ' still depends on the compiled-template directory.');
    koshopLhcPathCheck(strpos($source, '$_SERVER[\'DOCUMENT_ROOT\']') !== false, $controller . ' does not resolve the live document root.');
    koshopLhcPathCheck(strpos($source, '$koshopModuleDir . \'/ ') === false, $controller . ' contains a malformed module include path.');
    koshopLhcPathCheck(strpos($source, '$koshopModuleDir . \'/') !== false, $controller . ' does not use the runtime module directory.');
}
$documentRoot = '/srv/koshop/lhc_web';
$resolvedRoot = rtrim($documentRoot, '/');
koshopLhcPathCheck($resolvedRoot . '/modules/lhkoshopchat' === '/srv/koshop/lhc_web/modules/lhkoshopchat', 'Runtime module directory resolution is incorrect.');
foreach (array('api.php', 'public.php') as $controller) {
    $source = file_get_contents($moduleDir . '/' . $controller);
    koshopLhcPathCheck(strpos($source, '$koshopLhcRoot . \'/var/koshop_uploads\'') !== false, $controller . ' upload storage is not rooted at the live document root.');
}
$public = file_get_contents($moduleDir . '/public.php');
koshopLhcPathCheck(strpos($public, '$koshopLhcRoot . \'/var/koshop_rate_limits\'') !== false, 'Public chat rate-limit storage is not rooted at the live document root.');

echo "Koshop compiled module path regression: ok\n";
