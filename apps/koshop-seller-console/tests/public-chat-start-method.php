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


class CapturedInvalidBody extends RuntimeException {
    public int $status;
    public function __construct(int $status) { parent::__construct('captured request body error'); $this->status = $status; }
}
function pout($payload, $status = 200) { throw new CapturedInvalidBody((int)$status); }

// Evaluate the exact request decoder, replacing only the input stream with
// an isolated fixture file. No endpoint or real guest chat is created.
$publicSource = file_get_contents(__DIR__ . '/../../../third_party/live-helper-chat/lhc_web/modules/lhkoshopchat/public.php');
$decoderStart = strpos($publicSource, 'function pbody(');
$decoderEnd = strpos($publicSource, 'function ptext(', $decoderStart);
publicStartGuardCheck($decoderStart !== false && $decoderEnd !== false, 'Public JSON decoder must exist.');
$decoder = substr($publicSource, $decoderStart, $decoderEnd - $decoderStart);
eval(str_replace("'php://input'", '$GLOBALS["fixtureBodyPath"]', $decoder));
$GLOBALS['fixtureBodyPath'] = tempnam(sys_get_temp_dir(), 'koshop-json-');
try {
    foreach (['{bad', 'null', '42', 'true', '[]', '[{"name":"x"}]', '{"name":"x"} trailing'] as $invalid) {
        file_put_contents($GLOBALS['fixtureBodyPath'], $invalid);
        try {
            pbody();
            publicStartGuardCheck(false, 'Malformed or non-object JSON must be rejected rather than become an empty start request.');
        } catch (CapturedInvalidBody $error) {
            publicStartGuardCheck($error->status === 400, 'Malformed JSON must return 400.');
        }
    }
    foreach (['', '  ', '{}'] as $empty) {
        file_put_contents($GLOBALS['fixtureBodyPath'], $empty);
        publicStartGuardCheck(pbody() === [], 'Legacy empty POST and empty JSON object must remain supported.');
    }
    $valid = '{"name":"买家","product":{"id":2}}';
    file_put_contents($GLOBALS['fixtureBodyPath'], $valid);
    publicStartGuardCheck(pbody(strlen($valid)) === ['name'=>'买家','product'=>['id'=>2]], 'Valid object and exact byte limit must pass.');
    try {
        pbody(strlen($valid) - 1);
        publicStartGuardCheck(false, 'Oversized request must not be decoded.');
    } catch (CapturedInvalidBody $error) {
        publicStartGuardCheck($error->status === 413, 'Oversized request must retain 413.');
    }
} finally {
    @unlink($GLOBALS['fixtureBodyPath']);
}

echo "PASS public chat start method and unknown-route guards." . PHP_EOL;
