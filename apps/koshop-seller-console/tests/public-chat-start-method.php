<?php
require_once __DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public-request-guard.php';

function publicStartGuardCheck($condition, $message) {
    if (!$condition) {
        fwrite(STDERR, $message . PHP_EOL);
        exit(1);
    }
}

publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public') === 'start',
    'The bare public endpoint must remain a backwards-compatible start alias.');
publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public/?lang=zh') === 'start',
    'The bare public endpoint with query parameters must resolve to start.');
publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public/start') === 'start',
    'An explicit start route must resolve to start.');
publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public/(action)/send') === 'send',
    'Legacy action routes must remain supported.');
publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public/(action)/send-status') === 'send-status',
    'Public send-status reconciliation must resolve as an explicit action.');
publicStartGuardCheck(koshopPublicResolveAction(array(), '/index.php/koshopchat/public/not-a-real-action') === null,
    'Unknown routes must not fall back to start.');
publicStartGuardCheck(koshopPublicResolveAction(array('user_parameters_unordered' => array('action' => 'bogus')), '/index.php/koshopchat/public') === null,
    'Unknown explicit actions must be rejected instead of falling back to start.');
publicStartGuardCheck(koshopPublicStartMethodAllowed('POST'), 'POST must be allowed for start.');
foreach (array('GET', 'HEAD', 'OPTIONS', 'DELETE', 'PUT') as $method) {
    publicStartGuardCheck(!koshopPublicStartMethodAllowed($method), $method . ' must not create a chat.');
}

echo "PASS public chat start method and unknown-route guards." . PHP_EOL;
