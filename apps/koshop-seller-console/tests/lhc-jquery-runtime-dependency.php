<?php
declare(strict_types=1);

$root = dirname(__DIR__, 3);
$template = $root . '/third_party/live-helper-chat/lhc_web/design/defaulttheme/tpl/pagelayouts/parts/page_head_js.tpl.php';
$jquery = $root . '/third_party/live-helper-chat/lhc_web/design/defaulttheme/vendor/jquery/jquery.min.js';

if (!is_file($template) || !is_file($jquery)) {
    fwrite(STDERR, "LHC page-head template or required jQuery runtime asset is missing.\n");
    exit(1);
}

$templateSource = file_get_contents($template);
$jqueryPosition = strpos($templateSource, 'vendor/jquery/jquery.min.js');
$lhPosition = strpos($templateSource, 'js/lh.min.js');

if ($jqueryPosition === false || $lhPosition === false || $jqueryPosition > $lhPosition) {
    fwrite(STDERR, "LHC must load jQuery before lh.min.js in its compiled runtime bundle.\n");
    exit(1);
}

$jquerySource = file_get_contents($jquery);
if (!str_contains($jquerySource, 'jQuery v3.7.1') || !str_contains($jquerySource, 'jquery.org/license')) {
    fwrite(STDERR, "The vendored LHC jQuery asset is not the pinned, license-attributed jQuery 3.7.1 distribution.\n");
    exit(1);
}

echo "LHC jQuery runtime dependency: present, pinned, and ordered before lh.min.js.\n";
