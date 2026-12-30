<?php
declare(strict_types=1);

$root = dirname(__DIR__, 3);
$design = $root . '/third_party/live-helper-chat/lhc_web/design/defaulttheme';
$paths = [
    'jquery' => $design . '/vendor/jquery/jquery.min.js',
    'bootstrap_css' => $design . '/vendor/bootstrap/css/bootstrap.min.css',
    'bootstrap_js' => $design . '/vendor/bootstrap/js/bootstrap.min.js',
    'metis_menu' => $design . '/vendor/metisMenu/metisMenu.min.js',
];
foreach ($paths as $name => $path) {
    if (!is_file($path) || filesize($path) === 0) {
        fwrite(STDERR, "Missing or empty LHC runtime asset: {$name}\n");
        exit(1);
    }
}

$headJsPath = $design . '/tpl/pagelayouts/parts/page_head_js.tpl.php';
$headCssPath = $design . '/tpl/pagelayouts/parts/page_head_css.tpl.php';
$footerJsPath = $design . '/tpl/pagelayouts/parts/page_footer_js.tpl.php';
$headJs = file_get_contents($headJsPath);
$headCss = file_get_contents($headCssPath);
$footerJs = file_get_contents($footerJsPath);

$jqueryPosition = strpos($headJs, 'vendor/jquery/jquery.min.js');
$bootstrapPosition = strpos($headJs, 'vendor/bootstrap/js/bootstrap.min.js');
$lhPosition = strpos($headJs, 'js/lh.min.js');
if ($jqueryPosition === false || $bootstrapPosition === false || $lhPosition === false
    || !($jqueryPosition < $bootstrapPosition && $bootstrapPosition < $lhPosition)) {
    fwrite(STDERR, "LHC must load jQuery and Bootstrap before lh.min.js.\n");
    exit(1);
}
if (strpos($headCss, 'vendor/bootstrap/css/bootstrap.min.css') === false
    || strpos($footerJs, 'vendor/metisMenu/metisMenu.min.js') === false) {
    fwrite(STDERR, "LHC layout templates must reference the vendored Bootstrap CSS and MetisMenu runtime.\n");
    exit(1);
}

$jquerySource = file_get_contents($paths['jquery']);
$bootstrapCssSource = file_get_contents($paths['bootstrap_css']);
$bootstrapJsSource = file_get_contents($paths['bootstrap_js']);
$metisSource = file_get_contents($paths['metis_menu']);
$markers = [
    'jQuery 3.7.1' => str_contains($jquerySource, 'jQuery v3.7.1') && str_contains($jquerySource, 'jquery.org/license'),
    'Bootstrap CSS 5.3.3' => str_contains($bootstrapCssSource, 'Bootstrap  v5.3.3'),
    'Bootstrap JS 5.3.3' => str_contains($bootstrapJsSource, 'Bootstrap v5.3.3'),
    'MetisMenu 3.1.0' => str_contains($metisSource, '@version 3.1.0') && str_contains($metisSource, 'MIT'),
];
foreach ($markers as $name => $valid) {
    if (!$valid) {
        fwrite(STDERR, "Unexpected or unlicensed LHC runtime dependency: {$name}\n");
        exit(1);
    }
}

echo "LHC vendor runtime dependencies: present, version-pinned, licensed, and loaded in order.\n";
