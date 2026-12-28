<?php
declare(strict_types=1);

$lhcRoot = dirname(__DIR__, 3) . '/third_party/live-helper-chat/lhc_web';
if (!chdir($lhcRoot)) {
    fwrite(STDERR, "Unable to enter Live Helper Chat root.\n");
    exit(1);
}
require_once 'ezcomponents/Base/src/base.php';
ezcBase::addClassRepository('./', './lib/autoloads');
spl_autoload_register(array('ezcBase', 'autoload'), true, false);

foreach (array('ezcCacheStorageFile', 'ezcCacheStorageFileArray') as $class) {
    if (!class_exists($class)) {
        fwrite(STDERR, 'Missing eZ Cache storage class: ' . $class . PHP_EOL);
        exit(1);
    }
}

echo "Live Helper Chat eZ Cache storage autoload regression: ok\n";
